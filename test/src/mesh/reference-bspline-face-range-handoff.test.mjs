import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceTrace = require(REFERENCE_DIAGNOSTIC_MODULE)({ print() {}, printErr() {} })
const referencePublic = require(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

test('the reference classifier, vertex tool and B-spline control mesh share the measured face range', async () => {
    const [trace, stock] = await Promise.all([referenceTrace, referencePublic])
    const originalFace = process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
    const originalSegments = process.env.DEBUG_RANGE_SEGMENTS
    try {
        process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = '*'
        process.env.DEBUG_RANGE_SEGMENTS = '1'
        const fixtures = [
            buildConicTrimmedBsplineFixture({ degrees: [4, 3], curvature: 0.2 }),
            buildMultiwireBsplineFixture({ rotate: true, reverseCurves: true, vInteriorKnot: 0.37 }),
            buildPeriodicBsplineInnerWiresFixture({})
        ]
        for (const bytes of fixtures) {
            const faceId = Number(new TextDecoder().decode(bytes).match(/#(\d+)=ADVANCED_FACE/i)[1])
            for (const [linearUnit, scale] of [['millimeter', 1], ['inch', 25.4], ['foot', 304.8]]) {
                const options = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.02 / scale, angularDeflection: 0.61 }
                const face = trace.ReadStepFileWithTrace(bytes, options, {
                    faceIds: [faceId], traceOnly: true, traceFullShape: true, recordOriginalMeshingPass: true, recordRangeSplitterSegments: true
                }).trace.faces[0]
                delete globalThis.__rationalReplayDebugResult
                const result = await ReadStepFile(bytes, options)
                assert.deepStrictEqual(result, stock.ReadStepFile(bytes, options))
                const replay = globalThis.__rationalReplayDebugResult
                const range = replay.triangulation.rangeScale
                assert.deepStrictEqual([range.rangeU[0], range.rangeV[0]], face.rangeSplitterRangeMin)
                assert.deepStrictEqual([range.rangeU[1], range.rangeV[1]], face.rangeSplitterRangeMax)
                assert.deepStrictEqual([range.gridLengthU, range.gridLengthV], face.rangeSplitterLength)
                assert.deepStrictEqual([range.gridStepU, range.gridStepV], face.rangeSplitterDelta)
                assert.deepStrictEqual(range.computedTolerances, face.classifierTolerance)
                assert.deepStrictEqual(replay.candidateSeedUvs, face.surfaceNodes)
                assert.equal(face.rangeSplitterSegments.length, 120)
                assert.deepStrictEqual(
                    range.rangeSegments.map(({ axis, index, start, end, distance }) => [axis, index, start, end, distance]),
                    face.rangeSplitterSegments.map(({ axis, sampleIndex, fromPoint, toPoint, distance }) => [axis, sampleIndex, fromPoint, toPoint, distance])
                )
            }
        }
    } finally {
        if (originalFace === undefined) delete process.env.DEBUG_RATIONAL_REPLAY_FACE_ID
        else process.env.DEBUG_RATIONAL_REPLAY_FACE_ID = originalFace
        if (originalSegments === undefined) delete process.env.DEBUG_RANGE_SEGMENTS
        else process.env.DEBUG_RANGE_SEGMENTS = originalSegments
        delete globalThis.__rationalReplayDebugResult
    }
})
