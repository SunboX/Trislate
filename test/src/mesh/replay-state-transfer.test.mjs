import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Builds an independent live domain, including retained unused registered nodes. */
function createDomain(boundary) {
    const frontier = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, [], { constraintMode: 'replay', cleanupAtEnd: false })
    return ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, frontier, [], {
        constraintMode: 'replay',
        cleanupAtEnd: false,
        applyReplayFrontierAdjust: false
    })
}

for (const boundary of [
    [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4]
    ],
    [
        [-3, -1],
        [7, -1],
        [7, 2],
        [1, 5],
        [-3, 2]
    ]
]) {
    test(`exclusive replay transfer preserves graph lineage through accepted, duplicate and rejected nodes (${boundary.length} corners)`, () => {
        let copied = createDomain(boundary)
        let owned = createDomain(boundary)
        for (const candidate of [
            [1, 1],
            [1, 1],
            [2, 1],
            [100, 100],
            [0.7, 1.2]
        ]) {
            const originalState = owned.replayState
            const copiedInputState = copied.replayState
            const originalLinks = [...copiedInputState.links].map(([id, link]) => [id, { ...link, triangleIds: link.triangleIds.slice() }])
            const options = { constraintMode: 'replay', cleanupAtEnd: false, applyReplayFrontierAdjust: false, collectReplayOutcomes: true }
            copied = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, copied, [candidate], options)
            owned = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, owned, [candidate], { ...options, consumeReplayState: true })
            assert.equal(owned.replayState, originalState, 'Exclusive insertion must keep the live reference domain')
            assert.notEqual(copied.replayState, copiedInputState, 'Default insertion must keep its independent branch')
            assert.deepEqual([...copiedInputState.links], originalLinks, 'Default insertion must not mutate its input')
            assert.deepEqual(owned.positions, copied.positions)
            assert.deepEqual(owned.indices, copied.indices)
            assert.deepEqual(owned.triangleOrders, copied.triangleOrders)
            assert.deepEqual(owned.replayOutcomes, copied.replayOutcomes)
            assert.deepEqual([...owned.replayState.links], [...copied.replayState.links])
            assert.deepEqual([...owned.replayState.triangles], [...copied.replayState.triangles])
            assert.deepEqual([...owned.replayState.deletedLinkIds], [...copied.replayState.deletedLinkIds])
            assert.deepEqual(owned.replayState.computedCircleSelection.cells, copied.replayState.computedCircleSelection.cells)
            assert.deepEqual(owned.replayState.computedCircleSelection.circles, copied.replayState.computedCircleSelection.circles)
        }
    })
}
