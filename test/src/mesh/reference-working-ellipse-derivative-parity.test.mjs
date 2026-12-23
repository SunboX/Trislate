import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { WorkingTangentialCurve } from '../../../src/mesh/sampler/bspline/rails/working-tangential-curve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const stockPromise = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const rotated of [false, true]) {
    for (const tilt of [0.31, 0.73]) {
        for (const phase of [0.17, 0.83]) {
            test(`working ellipse derivatives match reference edge discretization: ${rotated}, ${tilt}, ${phase}`, async () => {
                const bytes = buildSeparateCircularCylinderFixture({
                    rotated,
                    firstAngle: 0,
                    secondAngle: 0.37,
                    secondRailTilt: tilt,
                    secondRailPhase: phase
                })
                for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                    const parameters = { linearUnit }
                    let job
                    const actual = await ReadStepFile(bytes, parameters, {
                        parallelMesh: {
                            /** Captures the authoritative transferred curve before meshing. */
                            async runMeshJobs(jobs, run) {
                                job = jobs[0]
                                return Promise.all(jobs.map(run))
                            }
                        }
                    })
                    assert.deepStrictEqual(actual, (await stockPromise).ReadStepFile(bytes, parameters))
                    // All post-shell assembly children share the source ellipse's physical 3D curve basis.
                    const children = job.faces[0].bounds.flatMap((bound) => bound.edges).filter((edge) => (edge.sourceEdgeId ?? edge.id) === 31)
                    assert.ok(children.length > 0)
                    const edge = children[0]
                    for (const child of children) assert.equal(child.curve, edge.curve)
                    const sourceId = edge.sourceEdgeId ?? edge.id
                    const evaluation = WorkingTangentialCurve.buildEllipseEvaluation(AnalyticGeometry.describeCurve(edge.curve), {
                        ...job.options.meshingSettings,
                        supportTransform: job.options.matrix,
                        workingSurfaceTransform: job.options.meshingSettings.occurrenceWorkingSurfaceTransform
                    })
                    assert.ok(evaluation)
                    const reference = (await referencePromise).ReadStepFileWithTrace(bytes, parameters, {
                        faceIds: [12],
                        edgeIds: [sourceId],
                        recordOriginalMeshingPass: true
                    })
                    assert.equal(reference.success, true)
                    let checked = 0
                    for (const referenceEdge of reference.trace.edges.filter((candidate) => candidate.edgeId === sourceId)) {
                        for (const estimate of referenceEdge.stepEstimates) {
                            const state = evaluation.evaluateDerivativeState(estimate.parameter)
                            for (const key of ['tangent', 'secondDerivative']) {
                                for (let axis = 0; axis < 3; axis += 1) {
                                    assert.ok(
                                        state[key][axis] === estimate[key][axis],
                                        JSON.stringify({
                                            linearUnit,
                                            parameter: estimate.parameter,
                                            key,
                                            axis,
                                            actual: state[key],
                                            expected: estimate[key]
                                        })
                                    )
                                }
                            }
                            checked += 1
                        }
                    }
                    assert.ok(checked > 0)
                }
            })
        }
    }
}
