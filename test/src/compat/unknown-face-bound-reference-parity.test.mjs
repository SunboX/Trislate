import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const load = createRequire(import.meta.url)

/**
 * Builds a square plate with a square hole.
 * @returns {string} STEP text.
 */
function buildPlate() {
    const step = new GeneratedStepFaces()
    const wires = [10, 3].map((half) => {
        const corners = [
            [-half, -half, 0],
            [half, -half, 0],
            [half, half, 0],
            [-half, half, 0]
        ]
        return corners.map((corner, index) => step.line(corner, corners[(index + 1) % 4]))
    })
    step.face(step.plane(), [wires[0], GeneratedStepFaces.reverse(wires[1])])
    return new TextDecoder().decode(step.bytes())
}

test('a bound of a type outside the schema is skipped like an unreadable one', async () => {
    const reference = await load(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const text = buildPlate()
    const triangles = []
    for (const type of ['FACE_BOUND', 'FACE_INNER_BOUND']) {
        const bytes = new TextEncoder().encode(text.replace('=FACE_BOUND(', `=${type}(`))
        // Only the JavaScript importer reports the omitted bound, so the diagnostics are checked on their own.
        const { diagnostics = [], ...actual } = await ReadStepFile(bytes, null)
        assert.deepStrictEqual(actual, reference.ReadStepFile(bytes, null), type)
        assert.equal(diagnostics.length, type === 'FACE_BOUND' ? 0 : 1, type)
        triangles.push(actual.meshes[0].index.array.length / 3)
    }
    assert.deepEqual(triangles, [8, 2])
})

test('a face keeps its place in the shell when all of its bounds have an unknown type', async () => {
    const reference = await load(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const bytes = new TextEncoder().encode(buildPlate().replace(/=FACE_(?:OUTER_)?BOUND\(/g, '=FACE_INNER_BOUND('))
    const { diagnostics = [], ...actual } = await ReadStepFile(bytes, null)

    assert.deepStrictEqual(actual, reference.ReadStepFile(bytes, null))
    assert.equal(diagnostics.length, 2)
    assert.equal(actual.meshes[0].index.array.length, 0)
})
