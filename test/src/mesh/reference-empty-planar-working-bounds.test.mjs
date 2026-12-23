import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildEmptyPlanarFaceFixture } from '../helpers/empty-planar-face-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePath = REFERENCE_DIAGNOSTIC_MODULE
const referencePromise = createRequire(import.meta.url)(referencePath)({ print() {}, printErr() {} })

for (const normal of [[0, 0, 1], [0, 1, 0], [0.6, 0, 0.8]]) {
    for (const linearUnit of ['millimeter', 'meter']) {
        test(`empty planar support retains the reference bounding budget ${JSON.stringify({ normal, linearUnit })}`, async () => {
            const bytes = buildEmptyPlanarFaceFixture({ normal })
            const parameters = { linearUnit }
            const reference = (await referencePromise).ReadStepFileWithTrace(bytes, parameters, { traceOnly: true, traceFullShape: true })
            assert.equal(reference.success, true)
            const captured = []
            await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /** Captures the ordinary meshing budget before face sampling. */
                    async runMeshJobs(jobs) {
                        captured.push(...jobs.map((job) => job.options.meshingSettings))
                        return jobs.map((job) => ({ ...job, mesh: null }))
                    }
                }
            })
            assert.ok(captured.length > 0)
            for (const settings of captured) {
                assert.equal(settings.workingLinearDeflection, reference.trace.meshingSettings.linearDeflection)
                assert.equal(settings.boundingBoxGap * settings.lengthUnitScale, reference.trace.meshingSettings.boundingBoxGap)
            }
        })
    }
}

test('a bounded companion face still contributes its reference box gap', async () => {
    const bytes = buildEmptyPlanarFaceFixture({ normal: [0.6, 0, 0.8], includeBoundedFace: true })
    const parameters = { linearUnit: 'meter' }
    const reference = (await referencePromise).ReadStepFileWithTrace(bytes, parameters, { traceOnly: true, traceFullShape: true })
    assert.equal(reference.success, true)
    const captured = []
    await ReadStepFile(bytes, parameters, {
        parallelMesh: {
            /** Captures the meshing budget shared by the mixed supports. */
            async runMeshJobs(jobs) {
                captured.push(...jobs.map((job) => job.options.meshingSettings))
                return jobs.map((job) => ({ ...job, mesh: null }))
            }
        }
    })
    assert.ok(captured.length > 0)
    assert.ok(reference.trace.meshingSettings.boundingBoxGap > 0)
    for (const settings of captured) {
        assert.equal(settings.workingLinearDeflection, reference.trace.meshingSettings.linearDeflection)
        assert.equal(settings.boundingBoxGap * settings.lengthUnitScale, reference.trace.meshingSettings.boundingBoxGap)
    }
})
