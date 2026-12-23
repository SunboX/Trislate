import { buildMultiFaceFixture } from '../helpers/multi-face-bspline-fixture.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_DIAGNOSTIC_MODULE)

test('face meshing retains the reference free-shape budget instead of selecting a budget by trim structure', async (context) => {
    const bytes = buildMultiFaceFixture()
    const reference = await referenceFactory({ print() {}, printErr() {} })
    for (const params of [
        null,
        {
            linearDeflectionType: 'bounding_box_ratio',
            linearDeflection: 0.0005,
            angularDeflection: 0.5
        }
    ]) {
        await context.test(`free-shape deflection ${params?.linearDeflection ?? 'default'}`, async () => {
            const expected = reference.ReadStepFileWithTrace(bytes, params, {
                outputFaceIds: [1],
                traceFullShape: true,
                traceOnly: true,
                recordOutputFaces: true,
                recordControlIterationReplay: false,
                recordControlNodeDecisions: false,
                recordSurfaceNodeReplay: false,
                recordFrontierNodeReplay: false
            })
            assert.equal(expected.success, true)
            assert.equal(expected.trace.outputFaces[0].sourceFaceId, 45)
            const records = []
            const previousTrace = process.env.TRACE_CAD_FACE_SAMPLER_IDS
            const previousError = console.error
            try {
                process.env.TRACE_CAD_FACE_SAMPLER_IDS = '45'
                console.error = (prefix, value) => {
                    if (prefix === 'TRACE_FACE_SAMPLER') {
                        records.push(JSON.parse(value))
                    }
                }
                assert.equal((await ReadStepFile(bytes, params)).success, true)
            } finally {
                console.error = previousError
                if (previousTrace === undefined) {
                    delete process.env.TRACE_CAD_FACE_SAMPLER_IDS
                } else {
                    process.env.TRACE_CAD_FACE_SAMPLER_IDS = previousTrace
                }
            }
            assert.equal(records.length, 1)
            assert.equal(records[0].settings.linearDeflection, expected.trace.meshingSettings.linearDeflection)
            assert.equal(records[0].settings.averageBoundingBoxSize, expected.trace.meshingSettings.averageBoundingBoxSize)
            assert.equal(records[0].settings.boundingBoxGap, expected.trace.meshingSettings.boundingBoxGap)
        })
    }
})
