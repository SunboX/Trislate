import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/** Places a shared-vertex outer wire and a crossing or contained second wire. */
function createBranchFixture({ crossing = true, offset = 0, angle = 0.31, scale = 2.3, ...flags } = {}) {
    const points = [
        [0, 0], [4, 0], [4, 3], [0, 3], [-4, 0], [-4, -3], [0, -3],
        ...(crossing
            ? [[offset - 1, -1], [offset + 1, -1], [offset + 1, 1], [offset - 1, 1]]
            : [[1, 0.5], [1, 1.2], [2, 1.2], [2, 0.5]])
    ].map(([x, y]) => [
        scale * (x * Math.cos(angle) - y * Math.sin(angle)) + 1.3,
        scale * (x * Math.sin(angle) + y * Math.cos(angle)) - 0.7,
        0
    ])
    return createPlanarWireFixture(points, [[0, 1, 2, 3, 0, 4, 5, 6], [7, 8, 9, 10]], {
        lineVectorMagnitude: 2.7,
        ...flags
    }).bytes
}

for (const offset of [0, 2]) {
    test(`loop splitting precedes intersecting-wire repair at crossing offset ${offset}`, async () => {
        const reference = await referencePromise
        for (const faceSameSense of [false, true]) for (const boundSameSense of [false, true]) {
            const parameters = boundSameSense ? null : { linearUnit: 'inch' }
            const input = createBranchFixture({ offset, faceSameSense, boundSameSense, reverseLineCurves: !faceSameSense })
            const expected = reference.ReadStepFile(input, parameters)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
            assert.deepStrictEqual(await ReadStepFile(input, parameters), expected, JSON.stringify({ faceSameSense, boundSameSense }))
        }
    })
}

test('orientation repair reverses rebuilt local wires while preserving contained holes', async () => {
    const reference = await referencePromise
    for (const scale of [0.2, 2.3]) for (const boundSameSense of [false, true]) {
        const input = createBranchFixture({ crossing: false, scale, boundSameSense })
        const parameters = scale < 1 ? { linearUnit: 'inch' } : null
        const expected = reference.ReadStepFile(input, parameters)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(await ReadStepFile(input, parameters), expected, JSON.stringify({ scale, boundSameSense }))
    }
})
