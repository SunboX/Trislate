import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Checks the restricted cone support before global relative deflection is computed. */

test('independently phased cone latitude wires retain reference bounds across geometry and working units', async (context) => {
    const modulePath = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(modulePath)({ print: () => {}, printErr: () => {} })
    const publicReference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const descriptor of [
        { radius: 2.7, height: 3.1, angle: 0.37, phase: 0.23 },
        { radius: 4.2, height: 2.3, angle: 0.61, phase: 1.3, rotated: true },
        { radius: 0.0042, height: 0.0023, angle: 0.41, phase: -0.17, unit: 'meter', origin: [-0.0023, 0.0017, 0.0031] }
    ]) {
        const bytes = buildConicalLatitudeFixture(descriptor)
        for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }]) {
            await context.test(JSON.stringify({ descriptor, parameters }), async () => {
                const expected = reference.ReadStepFileWithTrace(bytes, parameters, {
                    faceIds: [12], outputFaceIds: [1], recordOutputFaces: true, recordOriginalMeshingPass: true
                })
                assert.equal(expected.success, true)
                const publicResult = publicReference.ReadStepFile(bytes, parameters)
                assert.equal(publicResult.success, true)
                assert.deepEqual(expected.trace.outputFaces[0].points.flat(), publicResult.meshes[0].attributes.position.array)
                assert.deepEqual(expected.trace.outputFaces[0].triangles, publicResult.meshes[0].index.array)
                let job
                assert.equal((await ReadStepFile(bytes, parameters, {
                    parallelMesh: {
                        async runMeshJobs(jobs) {
                            job = jobs[0]
                            return jobs.map((entry) => ({ ...entry, mesh: null }))
                        }
                    }
                })).success, true)
                const scale = job.options.meshingSettings.lengthUnitScale
                const actual = MeshingBounds.resolveFaceBox(job.faces[0], { workingLengthScale: scale })
                assert.ok(actual)
                const face = expected.trace.faces[0]
                for (const [kind, reference, gap] of [
                    ['min', face.boundingBoxMin, -face.boundingBoxGap],
                    ['max', face.boundingBoxMax, face.boundingBoxGap]
                ]) {
                    for (const axis of [0, 1, 2]) {
                        const difference = Math.abs(actual[kind][axis] * scale + gap - reference[axis])
                        assert.ok(difference < 1e-12, JSON.stringify({ kind, axis, difference }))
                    }
                }
            })
        }
    }
})
