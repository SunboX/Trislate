import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Makes a cell with many distinct element IDs sampling several disjoint circumcircles.
 * The far bound widens the first reference cell sufficiently for the groups to share it.
 * @returns {{points: number[][], triples: number[][]}} Generated normalized UVs and three node IDs per reference circle.
 */
function circleGroups() {
    const points = [[-1, -1], [1000, 1000]]
    const triples = []
    for (let group = 0; group < 8; group++) {
        const x = 1 + group * 7
        const y = 2 + group * 3
        const start = points.length
        points.push([x, y], [x + 2, y], [x, y + 2])
        triples.push([start, start + 1, start + 2])
    }
    return { points, triples }
}

test('dense cell masks select compiled reference circles in binding order and preserve per-cell purge history through cloning and rebinding', async () => {
    const referenceModule = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(referenceModule)()
    const { points, triples } = circleGroups()
    const oracle = triples.map((nodes) => reference.TraceDelaunayCircumcircle(nodes.map((i) => points[i])))
    assert.ok(oracle.every((circle) => circle.success))
    const fast = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    const lists = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    // Reading the diagnostic map while empty keeps its live physical lists observable throughout the test.
    const cells = lists.cells
    const liveIds = []
    for (let id = 1; id <= 1024; id++) {
        const group = Math.floor((id - 1) / 64) % triples.length
        for (const selector of [fast, lists]) {
            assert.equal(selector.bindNodeValues(id, ...triples[group]), true)
        }
        liveIds.push(id)
    }
    const removed = new Set()
    for (let id = 2; id < 458; id += 2) {
        fast.deleteTriangle(id)
        lists.deleteTriangle(id)
        removed.add(id)
    }
    for (const point of [[1, 2], [2, 3], [50, 23], [30, 60], [NaN, 0]]) {
        const expected = liveIds.toReversed().filter((id) => {
            const circle = oracle[Math.floor((id - 1) / 64) % triples.length]
            const dx = point[0] - circle.center[0]
            const dy = point[1] - circle.center[1]
            return !removed.has(id) && dx * dx + dy * dy - circle.radiusSquared <= 1e-18
        })
        assert.deepEqual(fast.selectTriangleIds(point), expected)
        assert.deepEqual(fast.selectTriangleIds(point), lists.selectTriangleIds(point))
    }
    fast.bindNodeValues(1025, ...triples[2])
    lists.bindNodeValues(1025, ...triples[2])
    const fastFork = fast.clone()
    const listFork = lists.clone()
    // A clone materializes only prior inspections. The later deletion stays pending in both original cell lists.
    fast.deleteTriangle(1001)
    lists.deleteTriangle(1001)
    fastFork.bindNodeValues(1026, ...triples[3])
    listFork.bindNodeValues(1026, ...triples[3])
    for (let id = 500; id < 1020; id++) {
        fastFork.deleteTriangle(id)
        listFork.deleteTriangle(id)
    }
    assert.deepEqual(fastFork.selectTriangleIds([2, 3]), listFork.selectTriangleIds([2, 3]))
    fastFork.bindNodeValues(2, ...triples[0])
    listFork.bindNodeValues(2, ...triples[0])
    assert.deepEqual(fastFork.selectTriangleIds([2, 3]), listFork.selectTriangleIds([2, 3]))
    assert.deepEqual([...fastFork.cells], [...listFork.cells])
    assert.deepEqual([...fast.cells], [...cells])
    assert.equal(fast.cells, fast.cells)
})

test('reentrant reference circle registration keeps physical binding order before public cell lists escape', () => {
    const { points, triples } = circleGroups()
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(points, points)
    for (let id = 1; id <= 300; id++) {
        selector.bindNodeValues(id, ...triples[0])
    }
    selector.deleteTriangle(12)
    assert.equal(selector.selectTriangleIds([2, 3]).length, 299)
    const outerNodes = [...triples[0]]
    outerNodes.slice = () => {
        selector.bindNodeValues(302, ...triples[0])
        return [...triples[0]]
    }
    selector.bindTriangleNodes(301, outerNodes)
    const expected = [301, 302, ...Array.from({ length: 300 }, (_, i) => 300 - i).filter((id) => id !== 12)]
    assert.deepEqual(selector.selectTriangleIds([2, 3]), expected)
    assert.deepEqual([...selector.cells.values()][0], expected.toReversed())
})
