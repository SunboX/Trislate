import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePath = REFERENCE_DIAGNOSTIC_MODULE
const referencePromise = require(referencePath)({ locateFile: (file) => path.join(path.dirname(referencePath), file), print: () => {}, printErr: () => {} })

for (const variant of [
    { sameSense: false },
    {
        major: 3.8,
        minor: 0.6,
        u0: -0.27,
        u1: 0.93,
        v0: -0.89,
        v1: 0.31,
        phase: 1.23,
        permutation: [1, 2, 0],
        translation: [-3.7, 7.1, 2.9],
        sameSense: false
    }
]) {
    test(`reference working support bounds determine the transferred ratio budget ${JSON.stringify(variant)}`, async () => {
        const bytes = buildToroidalRectangleFixture(variant)
        for (const parameters of [null, { linearUnit: 'inch' }]) {
            const reference = (await referencePromise).ReadStepFileWithTrace(bytes, parameters, {
                recordOriginalMeshingPass: true,
                recordOutputFaces: true,
                traceOnly: true,
                recordSurfaceNodeReplay: false,
                recordFrontierNodeReplay: false,
                recordControlIterationTriangulations: false,
                recordControlIterationReplay: false,
                recordControlNodeDecisions: false
            })
            assert.equal(reference.success, true)
            let settings
            await ReadStepFile(bytes, parameters, {
                parallelMesh: {
                    /** Captures the ordinary occurrence budget before the mesh jobs execute. */
                    async runMeshJobs(jobs) {
                        settings = jobs[0].options.meshingSettings
                        return jobs.map((job) => ({ ...job, mesh: null }))
                    }
                }
            })
            assert.equal(settings.workingLinearDeflection, reference.trace.meshingSettings.linearDeflection)
            assert.equal(settings.workingMinimumCurveLength, reference.trace.meshingSettings.linearDeflection * 0.1)
        }
    })
}
