import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const stock = require(REFERENCE_MODULE)()
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })

/** Reads the shared working polygon or the separate topology repair child polygons from one cloned mesh job. */
function collectSharedPolygons(job, polygons) {
    const settings = job.options.meshingSettings
    for (const [id, owners] of settings.edgeOwnerSamplingInputs) {
        const plane = owners.find((owner) => owner.surface.type === 'plane')
        if (!plane || !owners.some((owner) => owner.surface.type !== 'plane')) continue
        const edge = plane.boundEdges.find((candidate) => candidate.id === id)
        if (edge.curveType !== 'B_SPLINE_CURVE_WITH_KNOTS') continue
        const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, plane.surface, settings)
        const retained = settings.edgePointOverrides.get(id)
        let physical
        if (samples.computedSplitSampleChains) {
            assert.equal(retained, undefined, 'each replacement child owns its interval and endpoints')
            physical = samples.computedSplitSampleChains.map((chain) => ({
                parameters: chain.map((sample) => sample.parameter),
                points: chain.map(({ position }) => WorkingPoint.read(position, settings.lengthUnitScale) ??
                    position.map((coordinate) => coordinate * settings.lengthUnitScale))
            }))
        } else {
            assert.ok(retained, 'the incident faces share their original edge polygon')
            physical = [{ parameters: retained.parameters, points: retained.storedWorkingPoints }]
        }
        polygons.set(id, { faceIds: owners.map((owner) => owner.faceId), physical })
    }
}

/** Checks each complete reference edge discretization run including both endpoints of every physical child. */
function assertPhysicalEdgePolygons(reference, physical) {
    const visited = new Set()
    for (const part of physical) {
        const increasing = part.parameters[0] < part.parameters.at(-1)
        const parameters = increasing ? part.parameters : part.parameters.toReversed()
        const points = increasing ? part.points : part.points.toReversed()
        // The reference collector appends the children in topological visitation order.
        const start = reference.finalParameters.findIndex((value, index) => Object.is(value, parameters[0]) &&
            isDeepStrictEqual(parameters, reference.finalParameters.slice(index, index + parameters.length)))
        assert.ok(start >= 0, 'physical interval parameters differ from the original meshing pass')
        assert.deepStrictEqual(points, reference.finalPoints.slice(start, start + parameters.length))
        for (let i = start; i < start + parameters.length; i += 1) {
            assert.equal(visited.has(i), false)
            visited.add(i)
        }
    }
    assert.equal(visited.size, reference.finalParameters.length)
}

test('planar owners share the reference spline polygons across wire sizes, units and physical seam splits', async () => {
    const fixtures = [
        buildBsplineExtrusionWireFixture({ degree: 3, cap: {} }).bytes,
        buildBsplineExtrusionWireFixture({ degree: 2, rational: true, reverseLoop: true,
            cap: { first: true, sameSense: false, returnSegments: 4 } }).bytes,
        buildPeriodicBsplineCircleBandFixture({ splineRails: true, planarCaps: true, reverseBounds: true }),
        buildPeriodicBsplineCircleBandFixture({ splineRails: true, planarCaps: true, reverseBounds: true,
            scale: 0.82, reverseFace: true, railQuarterTurns: [3, 1] })
    ]
    const parameters = [null, { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.0017, angularDeflection: 0.74 }]
    let sawPhysicalSplit = false
    for (const bytes of fixtures) {
        for (const request of parameters) {
            const polygons = new Map()
            const actual = await ReadStepFile(bytes, request, {
                parallelMesh: {
                    /** Validates the same polygons when the components cross a worker boundary. */
                    async runMeshJobs(jobs, run) {
                        const copies = structuredClone(jobs)
                        for (const job of copies) collectSharedPolygons(job, polygons)
                        return Promise.all(copies.map(run))
                    }
                }
            })
            assert.deepStrictEqual(actual, (await stock).ReadStepFile(bytes, request))
            assert.ok(polygons.size > 0)
            const { trace } = (await diagnostic).ReadStepFileWithTrace(bytes, request, {
                traceOnly: true,
                recordOriginalMeshingPass: true,
                edgeIds: [...polygons.keys()],
                faceIds: [...new Set([...polygons.values()].flatMap((polygon) => polygon.faceIds))]
            })
            for (const [id, { physical }] of polygons) {
                const edge = trace.edges.find((candidate) => candidate.edgeId === id)
                assert.ok(edge)
                assertPhysicalEdgePolygons(edge, physical)
                if (physical.length > 1) sawPhysicalSplit = true
            }
        }
    }
    assert.ok(sawPhysicalSplit)
})
