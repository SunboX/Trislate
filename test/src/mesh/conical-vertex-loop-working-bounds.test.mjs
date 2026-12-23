import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildConicalTransferFixture } from '../helpers/conical-transfer-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const shipping = require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
const diagnostics = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })

test('an untrimmed cone follows its physical apex pcurve or the infinite supporting V range', async () => {
    // These vertices fall on opposite sides of the wire tolerance at an angle of 0.32 radians.
    // The conical singularity's XYZ uses tan(angle), while its UV uses sin(angle).
    const points = [[0, 0, -3.017598980609398], [0, 0, -3.0175969806093983], [2, 0, 0]]
    for (const linearUnit of ['millimeter', 'meter', 'inch']) {
        for (const point of points) {
            for (const sibling of [true, false]) {
                const bytes = buildConicalTransferFixture([{ angle: 0.32, radius: 1, point, sibling }])
                const options = { linearUnit }
                const settings = (await diagnostics).ReadStepFileWithTrace(bytes, options, {
                    traceOnly: true, traceFullShape: true
                }).trace.meshingSettings
                const captured = []
                const actual = await ReadStepFile(bytes, options, {
                    parallelMesh: {
                        /** Checks the ordinary worker payload and executes its normal mesh builder. */
                        runMeshJobs(jobs, runJob) {
                            captured.push(...jobs.map((job) => job.options.meshingSettings))
                            return Promise.all(jobs.map(runJob))
                        }
                    }
                })
                assert.deepStrictEqual(actual, (await shipping).ReadStepFile(bytes, options))
                assert.ok(captured.length)
                for (const job of captured) {
                    assert.equal(job.workingLinearDeflection, settings.linearDeflection)
                    assert.equal(job.boundingBoxGap * job.lengthUnitScale, settings.boundingBoxGap)
                }
            }
        }
    }
})
