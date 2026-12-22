import assert from 'node:assert/strict'
import test from 'node:test'
import {
    collectClosedFrontierNodeOrder,
    orientFrontierMaterialToLeft,
    resolveFrontierDirections
} from '../../../src/mesh/sampler/triangulation/frontier-material-orientation.mjs'

test('frontier traversal follows the final successor and requires one complete cycle', () => {
    const links = [
        [2, 1],
        [1, 2],
        [0, 1],
        [2, 0]
    ]
    assert.deepEqual(collectClosedFrontierNodeOrder(3, links), [2, 0, 1])
    assert.deepEqual(collectClosedFrontierNodeOrder(4, links), [])
    assert.deepEqual(
        collectClosedFrontierNodeOrder(3, [
            [0, 1],
            [1, 2],
            [2, 1]
        ]),
        []
    )
    assert.deepEqual(
        collectClosedFrontierNodeOrder(3, [
            [0, 1],
            [1, 2]
        ]),
        []
    )
    assert.deepEqual(
        collectClosedFrontierNodeOrder(4, [
            [0, 1],
            [1, 0],
            [2, 3],
            [3, 2]
        ]),
        []
    )
    assert.deepEqual(collectClosedFrontierNodeOrder(1, [[0, 0]]), [0])
    assert.deepEqual(collectClosedFrontierNodeOrder(0, []), [])
})

test('a wire may reference sparse face nodes while retaining the allocated curve order', () => {
    const links = [
        [3, 8],
        [2, 3],
        [8, 2]
    ]
    const boundary = [
        [8, 3],
        [2, 8],
        [3, 2]
    ]
    assert.deepEqual(collectClosedFrontierNodeOrder(3, boundary), [8, 3, 2])
    const directions = resolveFrontierDirections(links, boundary)
    assert.deepEqual(directions, [boundary[0], boundary[2], boundary[1]])
    assert.strictEqual(directions[1], boundary[2])
    assert.deepEqual(links, [
        [3, 8],
        [2, 3],
        [8, 2]
    ])
})

test('material direction changes between outer and inner wires without reordering curve polygons', () => {
    const points = [
        [0, 0],
        [0, 2],
        [4, 2],
        [4, 0]
    ].map((uv) => ({ uv }))
    const boundary = [
        [1, 2],
        [3, 0],
        [0, 1],
        [2, 3]
    ]
    const links = [
        [0, 3],
        [2, 3],
        [1, 0],
        [1, 2],
        [0, 2]
    ]
    orientFrontierMaterialToLeft(points, boundary)
    assert.deepEqual(resolveFrontierDirections(links, boundary), [[0, 3], [3, 2], [1, 0], [2, 1], undefined])
    orientFrontierMaterialToLeft(points, boundary, false)
    assert.deepEqual(resolveFrontierDirections(links, boundary), [[3, 0], [2, 3], [0, 1], [1, 2], undefined])
})

test('coincident seam and collapsed links keep the first directed occurrence for either curve orientation', () => {
    const links = [
        [2, 0],
        [0, 2],
        [0, 1],
        [1, 1]
    ]
    const boundary = [
        [0, 2],
        [2, 0],
        [0, 1],
        [1, 1],
        [1, 0]
    ]
    const directions = resolveFrontierDirections(links, boundary)
    assert.strictEqual(directions[0], boundary[0])
    assert.strictEqual(directions[1], boundary[0])
    assert.strictEqual(directions[2], boundary[2])
    assert.strictEqual(directions[3], boundary[3])
    const retraced = [
        [1, 0],
        [0, 1]
    ]
    assert.strictEqual(resolveFrontierDirections([[0, 1]], retraced)[0], retraced[0])
})
