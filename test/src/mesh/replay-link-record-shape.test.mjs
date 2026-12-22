import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayTriangles } from '../../../src/mesh/sampler/bspline/polygons/cavity-state.mjs'
import { IndexedLinkMap } from '../../../src/mesh/sampler/bspline/polygons/indexed-link-map.mjs'
import { PackedMap } from '../../../src/mesh/sampler/bspline/polygons/packed-map.mjs'
import { MeshingFailure } from '../../../src/mesh/sampler/triangulation/mesh-failure.mjs'

/**
 * Creates an empty replay graph around the supplied link storage.
 * @param {Map<number, object>} links Link storage under test.
 * @returns {object} Replay state.
 */
function createState(links) {
    return {
        links,
        linkIdsByKey: new Map(),
        nodeLinks: new Map(),
        triangles: new PackedMap(),
        deletedLinkIds: [],
        nextLinkId: 1,
        nextTriangleId: 1
    }
}

test('a link in indexed storage has the fields and field order of a stored six-field record', () => {
    const state = createState(new IndexedLinkMap())
    state.fixedEdgeKeys = new Set(['2,5'])
    const reference = new IndexedLinkMap()
    const plans = [
        [4, 7, false],
        [5, 2, true],
        [9, 9, false],
        [7, 4, true]
    ]
    for (const [first, last, frontier] of plans) {
        const info = ReplayTriangles.ensureLink(state, first, last, frontier)
        const link = state.links.get(Math.abs(info))
        // The reference record receives `deleted` from the indexed storage itself.
        const expected = {
            id: link.id,
            firstNode: link.firstNode,
            lastNode: link.lastNode,
            frontier: link.frontier,
            fixed: link.fixed,
            triangleIds: []
        }
        reference.set(link.id, expected)
        assert.deepStrictEqual(link, expected)
        assert.deepStrictEqual(Object.keys(link), Object.keys(expected))
        assert.deepStrictEqual(Object.keys(link), ['id', 'firstNode', 'lastNode', 'frontier', 'fixed', 'triangleIds', 'deleted'])
        assert.equal(JSON.stringify(link), JSON.stringify(expected))
    }
    assert.deepStrictEqual([...state.links.keys()], [1, 2, 3])
    assert.equal(state.links.get(1).frontier, true)
    assert.equal(state.links.get(2).fixed, true)
    assert.equal(state.links.get(1).fixed, false)
})

test('a link in a plain map keeps six fields', () => {
    const state = createState(new Map())
    const info = ReplayTriangles.ensureLink(state, 1, 2, false)
    const link = state.links.get(info)
    assert.deepStrictEqual(Object.keys(link), ['id', 'firstNode', 'lastNode', 'frontier', 'fixed', 'triangleIds'])
    assert.deepStrictEqual(link, { id: 1, firstNode: 1, lastNode: 2, frontier: false, fixed: false, triangleIds: [] })
})

test('every new link owns an ordinary empty element list', () => {
    for (const links of [new IndexedLinkMap(), new Map()]) {
        const state = createState(links)
        const first = state.links.get(ReplayTriangles.ensureLink(state, 0, 1, false))
        const second = state.links.get(ReplayTriangles.ensureLink(state, 1, 2, false))
        for (const link of [first, second]) {
            assert.ok(Array.isArray(link.triangleIds))
            assert.equal(link.triangleIds.length, 0)
            assert.equal(0 in link.triangleIds, false)
            assert.deepStrictEqual(Object.keys(link.triangleIds), [])
            assert.deepStrictEqual([...link.triangleIds], [])
            assert.equal(link.triangleIds.includes(0), false)
            assert.equal(link.triangleIds.indexOf(0), -1)
            assert.equal(JSON.stringify(link.triangleIds), '[]')
        }
        assert.notEqual(first.triangleIds, second.triangleIds)
        first.triangleIds.push(11, 12, 13)
        assert.deepStrictEqual(first.triangleIds, [11, 12, 13])
        assert.deepStrictEqual(second.triangleIds, [])
    }
})

test('links accept two elements in attachment order and reject a third', () => {
    const state = createState(new IndexedLinkMap())
    const edges = [
        [0, 1],
        [1, 2],
        [2, 0],
        [1, 3],
        [3, 2],
        [1, 4],
        [4, 2]
    ].map(([first, last]) => ReplayTriangles.ensureLink(state, first, last, false))
    const firstTriangle = ReplayTriangles.addTriangleFromEdgeValues(state, edges[0], true, edges[1], true, edges[2], true)
    const secondTriangle = ReplayTriangles.addTriangleFromEdgeValues(state, edges[3], true, edges[4], true, edges[1], false)
    assert.deepStrictEqual(state.links.get(edges[1]).triangleIds, [firstTriangle, secondTriangle])
    assert.deepStrictEqual(state.links.get(edges[0]).triangleIds, [firstTriangle])
    assert.deepStrictEqual(state.links.get(edges[5]).triangleIds, [])
    assert.throws(
        () => ReplayTriangles.addTriangleFromEdgeValues(state, edges[5], true, edges[6], true, edges[1], false),
        MeshingFailure
    )
})
