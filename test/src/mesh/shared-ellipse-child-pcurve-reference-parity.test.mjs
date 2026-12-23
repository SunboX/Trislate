import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { AnalyticWireReplay } from '../../../src/mesh/sampler/ruled-surfaces/boundaries/analytic-wire-replay.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const source = new TextDecoder().decode(buildSeparateCircularCylinderFixture({
    secondRailTilt: 0.28,
    intersectingCylinder: { length: 3.6, meridian: 1.15, vertexAngle: -0.38, first: true }
}))
const representation = { lengthPrecision: 1e-6, planeAngleFactor: 0.01745329252 }
const parameters = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.4318, angularDeflection: 0.73 }
const require = createRequire(import.meta.url)
const stock = require(path.resolve(REFERENCE_MODULE))({ print: () => {}, printErr: () => {} })
const diagnostic = require(REFERENCE_DIAGNOSTIC_MODULE)({ print: () => {}, printErr: () => {} })

for (const faceIds of [[130, 12], [12, 130]]) {
    test(`shared ellipse preserves physical pcurves across support transfer order ${faceIds.join(',')}`, async () => {
        for (const placement of [{}, { permutation: [2, 0, 1], translation: [0.37, -0.91, 1.23] }]) {
            const bytes = buildStepFaceSubsetFixture(source, faceIds, placement, representation)
            let job
            const result = await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /**
                     * Runs the ordinary job through the worker structured-clone boundary.
                     * @param {object[]} jobs Transferred faces.
                     * @param {(job: object) => Promise<object>} run Worker implementation.
                     * @returns {Promise<object[]>} Completed jobs.
                     */
                    runMeshJobs(jobs, run) {
                        const copies = structuredClone(jobs)
                        job = copies.find((entry) => entry.faces.some((face) => face.id === 130))
                        return Promise.all(copies.map(run))
                    }
                }
            })
            assert.deepStrictEqual(result, (await stock).ReadStepFile(bytes, parameters))
            const reference = (await diagnostic).TraceStepTopology(bytes, { ...parameters, faceIds: [130] })
            assert.equal(reference.success, true)
            const physical = reference.faces[0].wires.flatMap((wire) => wire.edges).filter((edge) => edge.sourceId === 31)
            assert.equal(physical.length, 2)
            const face = job.faces.find((entry) => entry.id === 130)
            const settings = {
                ...job.options.meshingSettings,
                supportTransform: job.options.matrix,
                workingSurfaceTransform: job.options.meshingSettings.occurrenceWorkingSurfaceTransform
            }
            let checked = 0
            AnalyticWireReplay.buildWireReplay(face.bounds[0], AnalyticGeometry.describeSurface(face.surface.entity), settings, face.sameSense, {
                /**
                 * Compares stored children before mesh repair joins their endpoints.
                 * @param {{edges: object[], shiftedEdgeSampleChains: object[][]}} replay Ordered child intervals.
                 * @returns {void}
                 */
                onPcurveReplay({ edges, shiftedEdgeSampleChains }) {
                    for (const [index, edge] of edges.entries()) {
                        if (edge.id !== 31) {
                            continue
                        }
                        const chain = shiftedEdgeSampleChains[index]
                        const domain = [chain[0].parameter, chain.at(-1).parameter].sort((first, last) => first - last)
                        const candidate = physical.find((child) => child.firstParameter === domain[0] && child.lastParameter === domain[1])
                        assert.ok(candidate)
                        const referenceBuild = candidate.pcurveBspline
                        const pcurve = chain[0].pcurve.workingUnitPcurve ?? chain[0].pcurve
                        assert.equal(pcurve.degree, referenceBuild.degree)
                        assert.deepStrictEqual(pcurve.knotVector, referenceBuild.knots.flatMap((knot, i) => Array(referenceBuild.multiplicities[i]).fill(knot)))
                        // Splitting the second owner can move an entire child by one cylinder period.
                        // A single integral translation must reconcile all poles, including both endpoints.
                        const jump = referenceBuild.controlPoints[0][0] - pcurve.controlPoints[0][0]
                        const period = 2 * Math.PI
                        const shift = Math.round(jump / period) * period
                        assert.ok(Math.abs(shift) <= period)
                        assert.equal(pcurve.controlPoints.length, referenceBuild.controlPoints.length)
                        for (const [pole, [u, v]] of pcurve.controlPoints.entries()) {
                            const [expectedU, expectedV] = referenceBuild.controlPoints[pole]
                            assert.ok(Math.abs(u + shift - expectedU) < 3e-15)
                            assert.equal(v, expectedV)
                        }
                        checked += 1
                    }
                }
            })
            assert.equal(checked, physical.length)
        }
    })
}
