import assert from 'node:assert/strict'
import test from 'node:test'

import { collectShellFaceGroups } from '../../../src/brep/topology/shells.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'

test('reference split-shell traversal marks neighbors when pushed and follows stored edge order', () => {
    const first = createFace(70, [[1, true], [2, true]])
    const second = createFace(11, [[1, false], [3, true]])
    const third = createFace(90, [[2, false]])
    const fourth = createFace(5, [[3, false]])
    const isolated = createFace(80, [[9, true]])

    assert.deepEqual(faceIds(collectShellFaceGroups([isolated, first, second, third, fourth])), [[70, 90, 11, 5], [80]])
})

test('reference preserves source face order when a connected shell needs no orientation repair', () => {
    const faces = [
        createFace(70, [[1, true], [2, true]]),
        createFace(11, [[1, false], [3, true]]),
        createFace(90, [[2, false]]),
        createFace(5, [[3, false]])
    ]
    faces[0].sameSense = false
    faces[2].sameSense = false
    assert.deepEqual(faceIds(collectShellFaceGroups(faces)), [[70, 11, 90, 5]])
})

test('equal-sized shell components retain discovery order independently of STEP labels', () => {
    const faces = [
        createFace(900, [[1, true]]),
        createFace(800, [[1, false]]),
        createFace(10, [[2, true]]),
        createFace(20, [[2, false]])
    ]
    assert.deepEqual(faceIds(collectShellFaceGroups(faces)), [[900, 800], [10, 20]])
})

test('separate STEP edge entities remain distinct even when their endpoint vertices coincide', () => {
    const first = createFace(10, [[100, true]])
    const second = createFace(20, [[200, false]])
    for (const face of [first, second]) {
        face.bounds[0].edges[0].startVertexId = 1
        face.bounds[0].edges[0].endVertexId = 2
    }
    assert.deepEqual(faceIds(collectShellFaceGroups([first, second])), [[10], [20]])
})

test('polygon-loop reused edges compose the first owner orientation before shell repair', () => {
    const faces = [
        createFace(70, [[1, true], [2, true]]),
        createFace(11, [[1, true], [3, true]]),
        createFace(90, [[2, true]]),
        createFace(5, [[3, true]])
    ]
    faces[0].sameSense = false
    for (const face of faces) {
        for (const edge of face.bounds[0].edges) {
            edge.sourceCurveType = 'POLY_LOOP'
            edge.startVertexId = edge.id
            edge.endVertexId = edge.id + 100
            edge.id = -edge.id
        }
    }
    assert.deepEqual(faceIds(collectShellFaceGroups(faces)), [[70, 11, 90, 5]])
})

test('contradictory shell orientation repair preserves the input shell instead of publishing a failed DFS walk', () => {
    const faces = [
        createFace(70, [[1, true], [2, true]]),
        createFace(11, [[1, false], [3, true]]),
        createFace(90, [[2, false], [3, true]])
    ]
    assert.deepEqual(faceIds(collectShellFaceGroups(faces)), [[70, 11, 90]])
})

test('generated healed edge identities remain distinct despite coincident endpoint vertices', () => {
    const first = createFace(10, [[-100, true]])
    const second = createFace(20, [[-200, false]])
    for (const face of [first, second]) {
        face.bounds[0].edges[0].startVertexId = 1
        face.bounds[0].edges[0].endVertexId = 2
        face.bounds[0].edges[0].sourceEdgeId = 500
    }
    assert.deepEqual(faceIds(collectShellFaceGroups([first, second])), [[10], [20]])
})

test('misdirected faces of a closed shell turn to the side of the first face, in any order of the faces', () => {
    const random = createRandom(7)
    for (const [columns, rows] of [
        [3, 3],
        [8, 5],
        [60, 40]
    ]) {
        const misdirected = new Set()
        const faces = shuffle(
            createNet(columns, rows).map(({ id, edges }) => {
                const isTurned = random() < 0.4
                if (isTurned) {
                    misdirected.add(id)
                }
                return createFace(id, isTurned ? edges.map(([edge, sameSense]) => [edge, !sameSense]).toReversed() : edges)
            }),
            random
        )
        const groups = collectShellFaceGroups(faces)
        assert.equal(groups.length, 1)
        assert.deepEqual(new Set(faceIds(groups)[0]), new Set(faces.map((face) => face.id)))
        const turned = new Set(groups[0].filter((face) => face.sameSense === false).map((face) => face.id))
        const isFirstMisdirected = misdirected.has(faces[0].id)
        for (const { id } of faces) {
            assert.equal(turned.has(id), misdirected.has(id) !== isFirstMisdirected, `face ${id} of ${columns} by ${rows}`)
        }
    }
})

test('a shell keeps the walk in which its faces follow their neighbors', () => {
    // The faces form a row. One that has no neighbor among the placed faces waits for the next round.
    const strip = Array.from({ length: 6 }, (_, index) =>
        createFace(index + 1, [
            [index, false],
            [index + 1, index !== 3]
        ])
    )
    const order = [1, 5, 4, 6, 3, 2].map((id) => strip[id - 1])
    assert.deepEqual(faceIds(collectShellFaceGroups(order)), [[1, 2, 3, 4, 5, 6]])
    assert.deepEqual(
        collectShellFaceGroups(order)[0].map((face) => face.sameSense),
        [true, true, true, true, false, false]
    )
})

/**
 * Lists the faces of a closed net whose rows and columns end where they start.
 * @param {number} columns Faces around the net.
 * @param {number} rows Faces across the net.
 * @returns {{id: number, edges: [number, boolean][]}[]} Faces that use each edge once in both directions.
 */
function createNet(columns, rows) {
    return Array.from({ length: columns * rows }, (_, index) => {
        const [column, row] = [index % columns, Math.floor(index / columns)]
        const [right, above] = [((column + 1) % columns) + row * columns, column + ((row + 1) % rows) * columns]
        const upright = columns * rows
        return {
            id: index + 1,
            edges: [
                [index, true],
                [upright + right, true],
                [above, false],
                [upright + index, false]
            ]
        }
    })
}

/**
 * Brings a list into a random order.
 * @template T
 * @param {T[]} values List, which stays as it is.
 * @param {() => number} random Source of numbers between 0 and 1.
 * @returns {T[]} Same entries.
 */
function shuffle(values, random) {
    return values
        .map((value) => ({ value, place: random() }))
        .toSorted((first, second) => first.place - second.place)
        .map(({ value }) => value)
}

/**
 * Creates a topology-only face with explicit reference edge identity and orientation.
 *
 * @param {number} id Face label.
 * @param {[number, boolean][]} edges Edge identity/orientation pairs.
 * @returns {object} Face descriptor.
 */
function createFace(id, edges) {
    return {
        id,
        sameSense: true,
        bounds: [{ sameSense: true, edges: edges.map(([edgeId, sameSense]) => ({ id: edgeId, sameSense })) }]
    }
}

/**
 * Projects grouped face descriptors to their observable order.
 *
 * @param {object[][]} groups Connected shell groups.
 * @returns {number[][]} Grouped face identifiers.
 */
function faceIds(groups) {
    return groups.map((group) => group.map((face) => face.id))
}
