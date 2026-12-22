import { ReplayPolygonPredicates } from '../../../src/mesh/sampler/bspline/polygons/simple-polygon-predicates.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { ReplayStateExport } from '../../../src/mesh/sampler/bspline/polygons/replay-state-export.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { IndexedLinkMap } from '../../../src/mesh/sampler/bspline/polygons/indexed-link-map.mjs'

test('cloned link domains retain reference indexed reads before and after another polygon cleanup', () => {
    const links = new IndexedLinkMap()
    for (let id = 1; id <= 4000; id++) links.set(id, { id, firstNode: id, lastNode: id + 1, frontier: false, triangleIds: [] })
    for (let id = 1; id <= 2000; id += 3) links.delete(id)
    const clone = links.clone((link) => ({ ...link, triangleIds: link.triangleIds.slice() }))
    assert.ok(clone instanceof IndexedLinkMap)
    assert.equal(clone.bucketCount, links.bucketCount)
    assert.deepEqual(clone.computedEntries(), links.computedEntries())
    for (const id of [1, 2, 4, 100, 1024, 4000]) {
        assert.notEqual(clone.get(id), links.get(id))
        assert.deepEqual(clone.get(id), links.get(id))
        assert.notEqual(clone.get(id).triangleIds, links.get(id).triangleIds)
        assert.deepEqual(ReplayPolygonPredicates.orientedNodes(clone, -id), [id + 1, id])
    }
    // Removing a link changes its active status and movability.
    // Indexed link lookup still reads the old slot until mesh link insertion substitutes a queued ID.
    clone.delete(2)
    assert.equal(clone.has(2), false)
    assert.deepEqual(ReplayPolygonPredicates.orientedNodes(clone, 2), [2, 3])
    assert.equal(links.has(2), true)
    clone.set(2, { id: 2, firstNode: 7000, lastNode: 7001, frontier: false, triangleIds: [] })
    assert.deepEqual(ReplayPolygonPredicates.orientedNodes(clone, -2), [7001, 7000])
    assert.deepEqual(ReplayPolygonPredicates.orientedNodes(links, 2), [2, 3])
    const branch = clone.clone((link) => ({ ...link, triangleIds: link.triangleIds.slice() }))
    assert.deepEqual(branch.computedEntries(), clone.computedEntries())
    assert.deepEqual(branch.get(1), clone.get(1))
    branch.clear()
    assert.equal(branch.get(1), undefined)
    assert.ok(clone.get(1))
})

test('element order allocation handles large reference domains without variadic JavaScript calls', () => {
    const orders = Array.from({ length: 300000 }, (_, index) => index * 2 + 1)
    assert.equal(ReplayStateExport.resolveNextTriangleOrder(orders), 600000)
    orders[orders.length / 2] = 900001
    assert.equal(ReplayStateExport.resolveNextTriangleOrder(orders), 900002)
    assert.equal(ReplayStateExport.resolveNextTriangleOrder([]), 1)
    assert.equal(ReplayStateExport.resolveNextTriangleOrder([0, 10, 3, 2]), 11)
})

test('position compaction substitutes indexed slots without changing the reference domain history', () => {
    const positions = [
        [0, 0],
        [99, 99],
        [4, 0],
        [4, 4],
        [0, 4]
    ]
    const result = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation([], { positions, indices: [0, 2, 3, 0, 3, 4] }, [], {
        constraintMode: 'replay',
        applyReplayFrontierAdjust: false
    })
    assert.equal(result.positions.length, 4)
    assert.ok(result.replayState.links instanceof IndexedLinkMap)
    for (const [id, link] of result.replayState.links) {
        assert.equal(result.replayState.links.get(id), link)
        assert.ok(link.firstNode < 4 && link.lastNode < 4)
    }
})
