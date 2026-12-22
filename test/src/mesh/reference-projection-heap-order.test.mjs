import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { resolveDelaunayInsertionOrder } from '../../../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

// The reference orders points by a strict X+Y comparison, builds a heap and then
// sorts the heap, including ties between parent and child keys.
for (const [keys, expected] of [
    [
        [0, 0, 0, 0],
        [2, 0, 1, 3]
    ],
    [
        [0, 1, 0, 1, 0, 1],
        [4, 2, 0, 5, 1, 3]
    ],
    [
        [3, 1, 2, 1, 3, 2, 0, 0],
        [6, 7, 1, 3, 2, 5, 0, 4]
    ]
]) {
    test(`reference projection heap retains equal-key movement for ${keys.length} nodes`, () => {
        const points = keys.map((key, index) => [index, key - index])
        assert.deepEqual(resolveDelaunayInsertionOrder(points, 0, 'sum'), expected)
        assert.deepEqual(
            resolveDelaunayInsertionOrder(points, 7, 'sum'),
            expected.map((index) => index + 7)
        )
    })
}

test('reference projection heap preserves distinct projection order and source order', () => {
    const points = [
        [4, 1],
        [0, 1],
        [-2, 0],
        [2, 1]
    ]
    assert.deepEqual(resolveDelaunayInsertionOrder(points, 0, 'sum'), [2, 1, 3, 0])
    assert.deepEqual(resolveDelaunayInsertionOrder(points, 0, 'source'), [0, 1, 2, 3])
})

test('projection heap matches compiled reference ordering for large tied batches', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const count of [31, 256, 1024, 65536]) {
        for (const pattern of ['constant', 'grid', 'repeated']) {
            const points = Array.from({ length: count }, (unused, index) =>
                pattern === 'constant'
                    ? [0, 0]
                    : pattern === 'grid'
                      ? [index % 256, Math.floor(index / 256)]
                      : [index, ((index * 17) % 31) - index]
            )
            const expected = reference.TraceProjectionInsertionOrder(points)
            assert.equal(expected.success, true)
            assert.deepEqual(resolveDelaunayInsertionOrder(points, 0, 'sum'), expected.order)
        }
    }
})
