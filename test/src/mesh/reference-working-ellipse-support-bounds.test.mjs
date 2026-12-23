import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const rotated of [false, true]) {
    for (const secondRailTilt of [0.31, 0.73]) {
        test(`projected ellipse pole hulls retain the reference working meshing budget: ${rotated}, ${secondRailTilt}`, async () => {
            const bytes = buildSeparateCircularCylinderFixture({ rotated, secondRailTilt, secondAngle: 0.83, secondRailPhase: 0.17 })
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                const parameters = { linearUnit }
                const expected = (await referencePromise).ReadStepFileWithTrace(bytes, parameters, {
                    faceIds: [12],
                    recordOriginalMeshingPass: true,
                    traceOnly: true
                })
                assert.equal(expected.success, true)
                let settings
                await ReadStepFile(bytes, parameters, {
                    parallelMesh: {
                        /** Captures the ordinary occurrence's reference working budget. */
                        async runMeshJobs(jobs) {
                            settings = jobs[0].options.meshingSettings
                            return []
                        }
                    }
                })
                assert.equal(settings.workingLinearDeflection, expected.trace.meshingSettings.linearDeflection, linearUnit)
                assert.equal(settings.workingMinimumCurveLength, expected.trace.meshingSettings.linearDeflection * 0.1, linearUnit)
            }
        })
    }
}
