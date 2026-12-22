import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'

/**
 * Builds many small, scattered triangles inside one reference cell, plus a few large ones, so the dense-cell index uses sub-grids.
 * A far corner point widens the face box and with it the first reference cell.
 * @param {number} count Number of small triangles.
 * @returns {{points: number[][], triples: number[][]}} UV points and three node IDs per triangle in binding order.
 */
function scatteredTriangles(count) {
    const points = [
        [0, 0],
        [10, 10]
    ]
    const triples = []
    let seed = 12345
    /**
     * Returns the next value of a deterministic linear congruential sequence.
     * @returns {number} Pseudo-random value in [0, 1).
     */
    const next = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648
        return seed / 2147483648
    }
    for (let index = 0; index < count; index++) {
        const size = index % 97 === 0 ? 1.5 : 0.004 + next() * 0.01
        const x = 0.05 + next() * 1.8
        const y = 0.05 + next() * 1.8
        const start = points.length
        points.push([x, y], [x + size, y], [x, y + size])
        triples.push([start, start + 1, start + 2])
    }
    return { points, triples }
}

/**
 * Visits live circles from newest to oldest and checks which contain the query point.
 * @param {object} selector Exposed reference selector.
 * @param {number[]} point Query UV.
 * @returns {number[]} Selected IDs from the published records in descending ID order.
 */
function expectedSelection(selector, point) {
    const selected = []
    for (const [id, circle] of selector.circles) {
        if (circle.radius <= 0) {
            continue
        }
        const du = point[0] - circle.center[0]
        const dv = point[1] - circle.center[1]
        if (du * du + dv * dv - circle.radius * circle.radius <= 1e-18) {
            selected.push(id)
        }
    }
    return selected.sort((left, right) => right - left)
}

test('dense cells of small circles select the reference shot circles and keep the reference purge history', () => {
    const { points, triples } = scatteredTriangles(900)
    const fast = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const lists = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    // Reading the public lists keeps the reference selector on the sequential reference inspection.
    const referenceCells = lists.cells
    let nextId = 1
    /**
     * Binds the same triangle in both selectors under the next element ID.
     * @param {number[]} nodes Triangle node triplet.
     * @returns {void}
     */
    const bind = (nodes) => {
        assert.equal(fast.bindNodeValues(nextId, ...nodes), lists.bindNodeValues(nextId, ...nodes))
        nextId++
    }
    /**
     * Deletes one element ID in both selectors.
     * @param {number} id Element ID.
     * @returns {void}
     */
    const remove = (id) => {
        fast.deleteTriangle(id)
        lists.deleteTriangle(id)
    }
    for (const nodes of triples.slice(0, 600)) {
        bind(nodes)
    }
    const queries = []
    for (let index = 0; index < 400; index++) {
        const nodes = triples[index]
        queries.push(points[nodes[0]], [points[nodes[0]][0] + 0.002, points[nodes[0]][1] + 0.002], [NaN, 0.5])
    }
    for (let round = 0; round < 3; round++) {
        for (let id = 1 + round; id < nextId; id += 7) {
            remove(id)
        }
        for (const point of queries.slice(round * 300, round * 300 + 300)) {
            const selected = fast.selectTriangleIds(point)
            assert.deepEqual(selected, lists.selectTriangleIds(point))
            assert.deepEqual(selected, expectedSelection(lists, point))
        }
        for (const nodes of triples.slice(600 + round * 100, 700 + round * 100)) {
            bind(nodes)
        }
    }
    // Deletions after the last inspection must stay in the materialized lists, earlier ones must be purged.
    remove(nextId - 1)
    assert.deepEqual([...fast.cells], [...referenceCells])
})

test('a cloned dense selector materializes the inspected cell lists exactly', () => {
    const { points, triples } = scatteredTriangles(700)
    const fast = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const lists = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const referenceCells = lists.cells
    triples.forEach((nodes, index) => {
        fast.bindNodeValues(index + 1, ...nodes)
        lists.bindNodeValues(index + 1, ...nodes)
    })
    for (let id = 3; id <= triples.length; id += 5) {
        fast.deleteTriangle(id)
        lists.deleteTriangle(id)
    }
    for (const nodes of triples.slice(0, 50)) {
        assert.deepEqual(fast.selectTriangleIds(points[nodes[1]]), lists.selectTriangleIds(points[nodes[1]]))
    }
    fast.deleteTriangle(1)
    lists.deleteTriangle(1)
    const fastFork = fast.clone()
    const listFork = lists.clone()
    assert.deepEqual([...fastFork.cells], [...listFork.cells])
    assert.deepEqual([...fast.cells], [...referenceCells])
})
