import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('a placed trimmed revolution retains the complete reference control decision order', async (t) => {
    const require = createRequire(import.meta.url)
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    const shipping = await require(path.resolve(REFERENCE_MODULE))()
    const text = buildLineRevolutionTrimFixture({
        splineBasis: true,
        meridianRadialOffset: 0.5,
        radius: 2.7,
        height: 1.3,
        taper: 0.21,
        rotated: true,
        scale: 1.7
    })
    const bytes = new TextEncoder().encode(text)
    const faceId = [...parseStep(text).entities.values()].find((entity) => entity.name === 'ADVANCED_FACE').id
    const parameters = { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.003 }
    const trace = reference.ReadStepFileWithTrace(bytes, parameters, {
        faceIds: [faceId],
        traceOnly: true,
        traceFullShape: true,
        recordOriginalMeshingPass: true,
        recordControlNodeDecisions: true,
        recordControlIterationReplay: false,
        recordControlIterationTriangulations: false,
        recordFrontierNodeReplay: false,
        recordSurfaceNodeReplay: false
    })
    assert.equal(trace.success, true)
    const expected = trace.trace.faces.find((face) => face.faceId === faceId).controlNodeDecisions
    assert.ok(expected.some((decision) => decision.iteration > 1))
    const previousTrace = process.env.TRACE_CAD_REVOLUTION_TRIM
    let actual
    t.mock.method(console, 'error', (entry) => {
        if (typeof entry !== 'string' || !entry.startsWith('{')) return
        const record = JSON.parse(entry)
        if (record.faceId === faceId && Array.isArray(record.decisions)) actual = record.decisions
    })
    try {
        process.env.TRACE_CAD_REVOLUTION_TRIM = '1'
        assert.deepEqual(await ReadStepFile(bytes, parameters), shipping.ReadStepFile(bytes, parameters))
    } finally {
        if (previousTrace === undefined) delete process.env.TRACE_CAD_REVOLUTION_TRIM
        else process.env.TRACE_CAD_REVOLUTION_TRIM = previousTrace
    }
    assert.equal(actual.length, expected.length)
    for (const [index, decision] of actual.entries()) {
        for (const [key, value] of Object.entries(decision)) {
            if (Object.hasOwn(expected[index], key)) assert.deepEqual(value, expected[index][key], `decision ${index} ${key}`)
        }
    }
})
