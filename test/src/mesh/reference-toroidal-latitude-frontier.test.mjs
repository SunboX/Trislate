import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceReady = require(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})
const publicReference = require(REFERENCE_MODULE)()

for (const [major, minor, lower, upper, notch, rotation] of [
    [5, 0.11, 3.5, 4.68, 4.09, false],
    [5, 0.11, -0.3, 2.23, 1.2, false],
    [8, 0.035, -0.3, 2.23, 1.2, false],
    [8, 0.21, 3.5, 4.68, 4.09, false],
    [5, 0.035, 3.5, 4.68, 4.09, true]
]) {
    test(`the stored latitude pcurve retains every reference classifier point for a ${major}/${minor} torus at V=${lower}`, async () => {
        const original = buildPeriodicNotchedTorusFixture({ major, minor, lower, upper, notch, start: 1.2, end: 3.2, seam: 0.43 })
        const bytes = rotation
            ? buildStepFaceSubsetFixture(new TextDecoder().decode(original), 55, { permutation: [1, 2, 0], translation: [1.3, -2.7, 4.1] })
            : original
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.045, angularDeflection: 0.41 }
        const expected = (await publicReference).ReadStepFile(bytes, parameters)
        const reference = (await referenceReady).ReadStepFileWithTrace(bytes, parameters, {
            faceIds: [55],
            recordOriginalMeshingPass: true,
            traceFullShape: true,
            traceOnly: true,
            recordControlIterationTriangulations: false,
            recordControlIterationReplay: false,
            recordControlNodeDecisions: false,
            recordSurfaceNodeReplay: false,
            recordFrontierNodeReplay: false
        })
        assert.equal(expected.success, true)
        assert.equal(reference.success, true)
        const savedFace = process.env.DEBUG_TORUS_REPLAY_FACE_ID
        const savedTrace = globalThis.__torusReplayDebugResult
        try {
            process.env.DEBUG_TORUS_REPLAY_FACE_ID = '55'
            const actual = await ReadStepFile(bytes, parameters)
            const source = globalThis.__torusReplayDebugResult
            const referenceBuild = reference.trace.faces[0]
            assert.equal(source.faceId, referenceBuild.faceId)
            assert.deepStrictEqual(source.wire.classifierLoop.map(({ uv }) => uv), referenceBuild.classifierWires.at(-1))
            assert.deepStrictEqual([source.geometryScale.deltaU, source.geometryScale.deltaV], referenceBuild.rangeSplitterDelta)
            assert.deepStrictEqual(actual, expected)
        } finally {
            if (savedFace === undefined) delete process.env.DEBUG_TORUS_REPLAY_FACE_ID
            else process.env.DEBUG_TORUS_REPLAY_FACE_ID = savedFace
            if (savedTrace === undefined) delete globalThis.__torusReplayDebugResult
            else globalThis.__torusReplayDebugResult = savedTrace
        }
    })
}
