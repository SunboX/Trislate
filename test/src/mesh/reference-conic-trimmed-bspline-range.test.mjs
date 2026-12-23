import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceTrace = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const referencePublic = require(REFERENCE_MODULE)()

test('B-spline faces trimmed by nonperiodic conics preserve reference range nodes, edge order and complete output', async () => {
    const [reference, baseline] = await Promise.all([referenceTrace, referencePublic])
    const previous = process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
    try {
        process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = '80'
        for (const shape of [{}, { swapped: true }, { degrees: [4, 3], curvature: 0.2 }, { splineRails: false },
            { hyperbola: true }, { hyperbola: true, swapped: true }, { hyperbola: true, reverse: true, splineRails: false }]) {
            const bytes = buildConicTrimmedBsplineFixture(shape)
            for (const [linearUnit, millimeters] of [['millimeter', 1], ['inch', 25.4], ['foot', 304.8]]) {
                const params = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.05 / millimeters, angularDeflection: 0.5 }
                const context = JSON.stringify({ shape, linearUnit })
                const computedFace = reference.ReadStepFileWithTrace(bytes, params, {
                    faceIds: [80], traceOnly: true, traceFullShape: true
                }).trace.faces[0]
                const expected = baseline.ReadStepFile(bytes, params)
                globalThis.__rationalReplayDebugResult = null
                const actual = await ReadStepFile(bytes, params)
                assert.ok(computedFace.surfaceNodes.length && expected.meshes[0].index.array.length, context)
                assert.deepEqual(globalThis.__rationalReplayDebugResult?.candidateSeedUvs, computedFace.surfaceNodes, context)
                assert.deepEqual(actual, expected, context)
            }
        }
    } finally {
        if (previous === undefined) delete process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
        else process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = previous
        delete globalThis.__rationalReplayDebugResult
    }
})
