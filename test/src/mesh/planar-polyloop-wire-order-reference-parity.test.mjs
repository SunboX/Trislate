import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { sampleSingleLoopFace } from '../../../src/mesh/sampler/planar/loops/loop-triangulation.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const phase of [0.23, 0.71, 1.1]) {
    for (const warp of [0.0001, 0.0007]) {
        for (const faceSameSense of [true, false]) {
            test(`faceted wire ordering and orientation match reference: ${phase}, ${warp}, ${faceSameSense}`, async () => {
                // A faceted polygon need not lie exactly on its declared plane.
                // Projected pcurve lengths then differ from the stored 3D chord
                // lengths, exposing which edge starts the cyclic order and which occurrence owns each UV.
                const points = [
                    [0, 0, 0],
                    [2.3, 0, warp],
                    [2.29, 0.41, warp * 1.7],
                    [0.005, 0.4, warp * 0.4]
                ].map(([x, y, z]) => [1.3 + x * Math.cos(phase) - y * Math.sin(phase), -2.7 + x * Math.sin(phase) + y * Math.cos(phase), z])
                const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3]], { faceted: true, faceSameSense })
                for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                    const parameters = { linearUnit }
                    const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
                }
            })
        }
    }
}

test('the repaired faceted wire registers the reference ordered nodes before serialization', async () => {
    const diagnosticPath = REFERENCE_DIAGNOSTIC_MODULE
    const diagnostic = await createRequire(import.meta.url)(diagnosticPath)({ print() {}, printErr() {} })
    const points = [
        [0.75, -0.86, 0.00005],
        [1.95, -0.31, 0.00012],
        [2.25, 1.03, -0.0003],
        [1.32, 0.61, 0.00009],
        [-0.06, 0.83, 0.00007]
    ]
    for (const faceSameSense of [true, false]) {
        const { bytes, faceId } = createPlanarWireFixture(points, [[0, 1, 2, 3, 4]], {
            faceted: true, faceSameSense, boundSameSense: !faceSameSense
        })
        const trace = diagnostic.ReadStepFileWithTrace(bytes, null, { faceIds: [faceId], traceOnly: true, recordOriginalMeshingPass: true })
        assert.equal(trace.success, true)
        const expected = trace.trace.faces.find((face) => face.faceId === faceId)
        assert.ok(expected.frontierTriangles.length > 0)
        const sampled = []
        const actual = await ReadStepFile(bytes, null, {
            parallelMesh: {
                /** Checks the local wire before node export and indexed triangulation normal computation. */
                async runMeshJobs(jobs, run) {
                    for (const { faces, options } of jobs) {
                        for (const face of faces) {
                            sampled.push(sampleSingleLoopFace(face, AnalyticGeometry.describeSurface(face.surface.entity), options.meshingSettings))
                        }
                    }
                    return Promise.all(structuredClone(jobs).map(run))
                }
            }
        })
        assert.equal(sampled.length, 1)
        assert.deepEqual(sampled[0].positions, expected.points)
        assert.deepEqual(sampled[0].indices, expected.triangles)
        assert.deepEqual(actual, (await referencePromise).ReadStepFile(bytes, null))
    }
})
