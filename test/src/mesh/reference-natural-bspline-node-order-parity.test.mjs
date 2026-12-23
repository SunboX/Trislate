import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildNaturalBsplineSurfaceFixture } from '../helpers/natural-bspline-surface-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const closedAxis of [null, 0, 1]) {
    for (const [scale, moved] of [[1, false], [3.7, true]]) {
        for (const [linearUnit, unitScale] of [['millimeter', 1], ['inch', 1 / 25.4], ['foot', 1 / 304.8]]) {
            test(`natural B-spline node allocation matches reference ${JSON.stringify({ closedAxis, scale, moved, linearUnit })}`, async () => {
                const bytes = buildNaturalBsplineSurfaceFixture(scale, moved, closedAxis)
                const params = {
                    linearUnit,
                    linearDeflectionType: 'absolute_value',
                    linearDeflection: 0.008 * scale * unitScale,
                    angularDeflection: 0.5
                }
                const actual = await ReadStepFile(bytes, params)
                const expected = (await referencePromise).ReadStepFile(bytes, params)
                assert.equal(actual.success, true)
                assert.equal(expected.success, true)
                assert.equal(actual.meshes.length, 1)
                assert.equal(expected.meshes.length, 1)
                for (const field of ['position', 'normal']) {
                    assert.deepEqual(
                        Array.from(actual.meshes[0].attributes[field].array),
                        Array.from(expected.meshes[0].attributes[field].array)
                    )
                }
                assert.deepEqual(Array.from(actual.meshes[0].index.array), Array.from(expected.meshes[0].index.array))
            })
        }
    }
}

test('selected natural B-spline refinement retains its decisions and per-pass geometry', async () => {
    const bytes = buildNaturalBsplineSurfaceFixture(1.6, true, 0)
    const expected = (await referencePromise).ReadStepFile(bytes, null)
    const savedFace = process.env.DEBUG_GEOMETRIC_SET_REPLAY_FACE_ID
    const savedTrace = Object.getOwnPropertyDescriptor(globalThis, '__geometricSetReplay')
    try {
        delete process.env.DEBUG_GEOMETRIC_SET_REPLAY_FACE_ID
        delete globalThis.__geometricSetReplay
        assert.deepEqual(await ReadStepFile(bytes, null), expected)
        assert.equal(globalThis.__geometricSetReplay, undefined)

        // The fixture's natural surface is STEP entity #11.
        process.env.DEBUG_GEOMETRIC_SET_REPLAY_FACE_ID = '11'
        assert.deepEqual(await ReadStepFile(bytes, null), expected)
        const { face, triangulation } = globalThis.__geometricSetReplay
        assert.equal(face.id, 11)
        assert.ok(triangulation.controlNodeDecisions.length > 0)
        assert.ok(triangulation.controlIterationTriangulations.length > 0)
        for (const step of triangulation.controlIterationTriangulations) {
            assert.ok(step.positions.length > 0)
            assert.ok(step.indices.length > 0)
            assert.ok(step.indices.every((id) => id >= 0 && id < step.positions.length))
            assert.ok(Array.isArray(step.replayOutcomes))
        }
    } finally {
        if (savedFace === undefined) delete process.env.DEBUG_GEOMETRIC_SET_REPLAY_FACE_ID
        else process.env.DEBUG_GEOMETRIC_SET_REPLAY_FACE_ID = savedFace
        if (savedTrace) Object.defineProperty(globalThis, '__geometricSetReplay', savedTrace)
        else delete globalThis.__geometricSetReplay
    }
})
