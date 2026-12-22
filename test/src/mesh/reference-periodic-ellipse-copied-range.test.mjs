import { AnalyticWireReplay } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { EllipseCylinderPcurve } from '../../../src/mesh/sampler/pcurves/projected-ellipse-cylinder-pcurve.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const stockPromise = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const rotated of [false, true]) {
    for (const secondAngle of [0.37, 0.83, 1.21]) {
        for (const secondRailTilt of [0.31, 0.73]) {
            test(`periodic ellipse replacements retain reference copied 3D curve ranges: ${rotated}, ${secondAngle}, ${secondRailTilt}`, async () => {
                const bytes = buildSeparateCircularCylinderFixture({
                    rotated,
                    secondAngle,
                    secondRailTilt,
                    firstAngle: 0,
                    secondRailPhase: 0.17
                })
                for (const [linearUnit, scale] of [
                    ['millimeter', 1],
                    ['inch', 1 / 25.4],
                    ['foot', 1 / 304.8]
                ]) {
                    const parameters = {
                        linearUnit,
                        linearDeflectionType: 'absolute_value',
                        linearDeflection: 0.031 * scale,
                        angularDeflection: 0.5
                    }
                    let job
                    const actual = await ReadStepFile(bytes, parameters, {
                        parallelMesh: {
                            /** Captures the transferred owner graph before meshing. */
                            async runMeshJobs(jobs, run) {
                                job = jobs[0]
                                return Promise.all(jobs.map(run))
                            }
                        }
                    })
                    const face = job.faces[0]
                    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
                    const settings = {
                        ...job.options.meshingSettings,
                        supportTransform: job.options.matrix,
                        workingSurfaceTransform: job.options.meshingSettings.occurrenceWorkingSurfaceTransform
                    }
                    // Shell assembly has already split the owner into physical children. The lookup
                    // enters each final edge polygon in increasing 3D curve order, including both seam banks.
                    const bound = face.bounds[0]
                    const wire = AnalyticWireReplay.buildWireReplay(bound, surface, settings, face.sameSense)
                    const chains = []
                    for (const [index, sourceIndex] of wire.edgeSourceIndexes.entries()) {
                        const child = bound.edges[sourceIndex]
                        if (child.curveType !== 'ELLIPSE') continue
                        const nodes = wire.edgePolygons[index]
                        chains.push({ child, parameters: wire.edgeParameters[index], nodes })
                    }
                    const reference = (await referencePromise).ReadStepFileWithTrace(bytes, parameters, {
                        faceIds: [face.id],
                        recordOriginalMeshingPass: true
                    })
                    assert.equal(reference.success, true)
                    assert.deepStrictEqual(actual, (await stockPromise).ReadStepFile(bytes, parameters))
                    const computedFace = reference.trace.faces[0]
                    const polygons = computedFace.edgePolygons.filter((polygon) => polygon.edgeId === 31)
                    assert.ok(chains.length > 1)
                    assert.equal(chains.length, polygons.length)
                    let checked = 0
                    for (const { child, parameters, nodes } of chains) {
                        assert.equal(child.sourceEdgeId, 31)
                        const ellipse = AnalyticGeometry.describeCurve(child.curve)
                        const adaptor = EllipseCylinderPcurve.buildProjectedEdgePcurve(child, ellipse, surface, settings)
                        assert.ok(child.composedCylinderPcurve)
                        assert.equal(adaptor.composedCylinderPlacement, child.composedCylinderPcurve)
                        const domain = child.workingParameterRange
                        const polygon = polygons.find(
                            (candidate) => candidate.parameters[0] === domain[0] && candidate.parameters.at(-1) === domain[1]
                        )
                        assert.ok(polygon, `Missing physical ellipse interval ${JSON.stringify({ linearUnit, domain })}`)
                        assert.deepStrictEqual(parameters, polygon.parameters)
                        assert.deepStrictEqual([parameters[0], parameters.at(-1)], domain)
                        assert.deepStrictEqual(child.transferredParameterRange, domain)
                        assert.deepStrictEqual(nodes, polygon.nodes)
                        for (const [index, node] of nodes.entries()) {
                            const position = wire.frontierLoop[node].position
                            const working =
                                WorkingPoint.read(position, settings.lengthUnitScale) ??
                                position.map((value) => value * settings.lengthUnitScale)
                            assert.deepStrictEqual(working, computedFace.points[polygon.nodes[index]])
                            checked += 1
                        }
                    }
                    assert.ok(checked > 0)
                }
            })
        }
    }
}
