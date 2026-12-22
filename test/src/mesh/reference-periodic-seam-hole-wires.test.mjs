import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PeriodicCircleSeam } from '../../../src/mesh/sampler/periodic/circular-periodic-seam-sampling.mjs'
import { AnalyticWireReplay } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'

import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const require = createRequire(import.meta.url)

test('periodic seam selection ignores contractible hole wires and retains reference split-edge nodes', async () => {
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {},
        printErr: () => {}
    })
    const dist = await require(REFERENCE_MODULE)({ print: () => {}, printErr: () => {} })
    for (const options of [
        { firstAngle: 0.3, secondAngle: 2.1, holes: [{ startAngle: 1.2, endAngle: 1.8 }] },
        { firstAngle: 0.81, secondAngle: 1.73, scale: 0.67, rotated: true, holes: [{ startAngle: 2.5, endAngle: 3.4 }] },
        {
            firstAngle: 0.35,
            secondAngle: 1.3,
            scale: 0.7,
            rotated: true,
            surfaceAxis: [1e-14, 0, 1],
            holes: [{ startAngle: 2.7, endAngle: 3.2 }]
        },
        {
            firstAngle: 1.1,
            secondAngle: -0.45,
            scale: 1.8,
            holes: [{ startAngle: 1.6, endAngle: 2.3 }, { startAngle: 3.7, endAngle: 4.1 }]
        },
        {
            firstAngle: 2.3,
            secondAngle: 0.4,
            secondRailTilt: 0.28,
            holes: [{ startAngle: 1.3, endAngle: 1.8 }]
        }
    ]) {
        const bytes = buildSeparateCircularCylinderFixture(options)
        const trace = referenceBuild.ReadStepFileWithTrace(bytes, null, {
            faceIds: [12],
            outputFaceIds: [1],
            recordOutputFaces: true,
            traceOnly: true
        })
        assert.equal(trace.success, true)
        const reference = dist.ReadStepFile(bytes, null).meshes[0]
        assert.deepEqual(
            trace.trace.outputFaces[0].points.flat(),
            reference.attributes.position.array,
            'Diagnostic positions must match the external reference mesh'
        )
        assert.deepEqual(
            trace.trace.outputFaces[0].triangles,
            reference.index.array,
            'Diagnostic connectivity must match the external reference mesh'
        )
        assert.deepStrictEqual(await ReadStepFile(bytes, null), dist.ReadStepFile(bytes, null))
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        // Intersect the transferred winding rails before face repair installs its seam.
        const { faces } = PlanarTopology.build(linked, semantic.roots[0].representation, { fixPlanarIntersections: false })
        const settings = buildMeshingSettings(faces, null, semantic.units.length)
        let splitCount = 0
        for (const edge of faces[0].bounds.flatMap((bound) => bound.edges)) {
            const points = PeriodicCircleSeam.sampleMissingSeamEdge(edge, AnalyticGeometry.describeCurve(edge.curve), settings)
            if (!points) continue
            splitCount += 1
            const expected = trace.trace.edges.find((candidate) => candidate.edgeId === edge.id).finalPoints
            const actualUnique = uniquePoints(points)
            const expectedUnique = uniquePoints(expected)
            assert.equal(actualUnique.length, expectedUnique.length, `edge ${edge.id} split node count`)
            for (const point of actualUnique) {
                assert.ok(expectedUnique.some((candidate) => Math.hypot(...point.map((value, axis) => value - candidate[axis])) < 1e-9))
            }
        }
        assert.ok(splitCount > 0, 'The differing rail anchors must produce a retained split edge')
    }
})

test('later periodic owners prefer a common endpoint inserted by earlier shared-edge healing', async () => {
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {},
        printErr: () => {}
    })
    const dist = await require(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const options of [{}, { scale: 2.3, rotated: true }]) {
        const bytes = buildSeparateCircularCylinderFixture({ ...options, firstAngle: 0.3, secondAngle: 2.1, coneContinuation: true })
        assert.deepStrictEqual(await ReadStepFile(bytes, null), dist.ReadStepFile(bytes, null))
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        // Intersect the transferred winding rails before face repair installs its seam.
        const { faces } = PlanarTopology.build(linked, semantic.roots[0].representation, { fixPlanarIntersections: false })
        const settings = buildMeshingSettings(faces, null, semantic.units.length)
        const outer = faces.find((face) => face.id === 70).bounds.flatMap((bound) => bound.edges).find((edge) => edge.id === 80)
        const split = PeriodicCircleSeam.sampleMissingSeamEdge(outer, AnalyticGeometry.describeCurve(outer.curve), settings)
        assert.equal(split, null, 'The common donated seam is already the outer rail endpoint')
        const trace = referenceBuild.ReadStepFileWithTrace(bytes, null, { faceIds: [70], traceOnly: true })
        const edge = trace.trace.edges.find((candidate) => candidate.edgeId === 80)
        assert.ok(edge)
        assert.equal(edge.curveLastParameter - edge.curveFirstParameter, Math.PI * 2, 'Reference retains one complete unsplit outer interval')
    }
})

/** Removes repeated edge endpoints when reference traces concatenate replacement intervals. */
function uniquePoints(values) {
    return [...new Map(values.map((point) => [point.map((value) => value.toFixed(8)).join(','), point])).values()]
}


test('a displaced line and closed ellipse retain the original edge discretization on a holed cylinder', async () => {
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
    const stock = await require(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const [placement, parameters] of [
        [{}, null],
        [{ rotated: true, scale: 0.67 }, { linearUnit: 'foot', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0011, angularDeflection: 0.42 }]
    ]) {
        const bytes = buildSeparateCircularCylinderFixture({
            firstAngle: 2.3, secondAngle: 0.4, secondRailTilt: 0.28, holes: [{ startAngle: 1.3, endAngle: 1.8 }], ...placement
        })
        let job
        const result = await ReadStepFile(bytes, parameters, { parallelMesh: { async runMeshJobs(jobs, run) {
            job = jobs[0]
            return Promise.all(structuredClone(jobs).map(run))
        } } })
        assert.deepStrictEqual(result, stock.ReadStepFile(bytes, parameters))
        const { trace } = referenceBuild.ReadStepFileWithTrace(bytes, parameters, { faceIds: [12], edgeIds: [31,233], recordOriginalMeshingPass: true })
        const edgesToCheck = new Set(trace.edges.filter((edge) => edge.curveType === 'ellipse' || edge.edgeDeflection > trace.meshingSettings.linearDeflection).map((edge) => edge.edgeId))
        assert.deepEqual(edgesToCheck, new Set([31, 233]))
        const face = job.faces[0]
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const settings = {
            ...job.options.meshingSettings, supportTransform: job.options.matrix,
            workingSurfaceTransform: job.options.meshingSettings.occurrenceWorkingSurfaceTransform
        }
        for (const bound of face.bounds) {
            const replay = AnalyticWireReplay.buildWireReplay(bound, surface, settings, face.sameSense)
            for (const [index, sourceIndex] of replay.edgeSourceIndexes.entries()) {
                const id = bound.edges[sourceIndex].sourceEdgeId
                if (!edgesToCheck.delete(id)) continue
                const expected = trace.faces[0].edgePolygons.find((polygon) => polygon.edgeId === id)
                assert.deepEqual(replay.edgeParameters[index], expected.parameters)
                const points = replay.edgePolygons[index].map((node) => {
                    const xyz = replay.frontierLoop[node].position
                    return WorkingPoint.read(xyz, settings.lengthUnitScale) ?? xyz.map((value) => value * settings.lengthUnitScale)
                })
                assert.deepEqual(points, expected.nodes.map((node) => trace.faces[0].points[node]))
            }
        }
        assert.equal(edgesToCheck.size, 0)
    }
})
