import { LiveReplayCleanup } from '../../../src/mesh/sampler/bspline/polygons/live-replay-cleanup.mjs'
import { ReplayTriangles } from '../../../src/mesh/sampler/bspline/polygons/cavity-state.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Creates an exclusively owned graph with ordinary public mutation maps. */
function state() {
    return {
        links: new Map(),
        linkIdsByKey: new Map(),
        nodeLinks: new Map(),
        triangles: new Map(),
        deletedLinkIds: [],
        nextLinkId: 1,
        nextTriangleId: 1,
        computedCircleSelection: null
    }
}

/** Compares all observable graph membership, incidence and deleted-ID ordering. */
function equal(actual, expected) {
    assert.deepEqual([...actual.links], [...expected.links])
    assert.deepEqual([...actual.triangles], [...expected.triangles])
    assert.deepEqual([...actual.nodeLinks], [...expected.nodeLinks])
    assert.deepEqual(actual.deletedLinkIds, expected.deletedLinkIds)
    assert.equal(actual.nextLinkId, expected.nextLinkId)
}

test('incremental cleanup preserves original allocation order across detachment, reattachment and ID reuse', () => {
    const reference = state(),
        actual = state()
    for (const graph of [reference, actual]) {
        ReplayTriangles.addTriangleFromNodes(graph, [0, 1, 2], new Set())
        ReplayTriangles.addTriangleFromNodes(graph, [0, 2, 3], new Set())
    }
    assert.equal(LiveReplayCleanup.beginCleanup(actual), true)
    const operations = [
        (graph) => ReplayLinks.deleteTriangle(graph, 2),
        (graph) => ReplayLinks.deleteTriangle(graph, 1),
        (graph) => ReplayTriangles.addTriangleFromNodes(graph, [0, 1, 2], new Set()),
        (graph) => ReplayTriangles.ensureLink(graph, 7, 8, false),
        (graph) => ReplayTriangles.ensureLink(graph, 8, 9, true),
        (graph) => ReplayLinks.deleteTriangle(graph, 3),
        (graph) => ReplayTriangles.ensureLink(graph, 9, 10, false),
        (graph) => ReplayTriangles.ensureLink(graph, 11, 12, false)
    ]
    for (const operation of operations) for (const graph of [reference, actual]) operation(graph)
    for (const graph of [reference, actual]) ReplayInteriorInsertion.synchronizeStateToLiveTriangles(graph)
    equal(actual, reference)
    for (const graph of [reference, actual]) {
        const id = ReplayTriangles.ensureLink(graph, 13, 14, false)
        ReplayLinks.removeLink(graph, id)
        ReplayTriangles.ensureLink(graph, 15, 16, false)
        ReplayTriangles.addTriangleFromNodes(graph, [2, 3, 4], new Set())
        ReplayInteriorInsertion.synchronizeStateToLiveTriangles(graph)
    }
    equal(actual, reference)
})

test('incomplete incidence and whole-map replacement keep complete synchronization available', () => {
    const graph = state()
    graph.triangles.set(1, { id: 1, edgeIds: [5, 6, 7], edgeOrientations: [true, true, true] })
    assert.equal(LiveReplayCleanup.beginCleanup(graph), false)
    ReplayInteriorInsertion.synchronizeStateToLiveTriangles(graph)
    assert.equal(graph.triangles.size, 0)
    assert.equal(LiveReplayCleanup.beginCleanup(graph), true)
    ReplayTriangles.addTriangleFromEdgeValues(graph, 5, true, 6, true, 7, true)
    ReplayInteriorInsertion.synchronizeStateToLiveTriangles(graph)
    assert.equal(graph.triangles.size, 0)
    assert.equal(LiveReplayCleanup.beginCleanup(graph), true)
    LiveReplayCleanup.endCleanup(graph)
    graph.triangles.set(3, { id: 3, edgeIds: [5, 6, 7], edgeOrientations: [true, true, true] })
    ReplayInteriorInsertion.synchronizeStateToLiveTriangles(graph)
    assert.equal(graph.triangles.size, 0)
    assert.equal(LiveReplayCleanup.beginCleanup(graph), true)
    graph.links = new Map(graph.links)
    graph.triangles.set(2, { id: 2, edgeIds: [5, 6, 7], edgeOrientations: [true, true, true] })
    ReplayInteriorInsertion.synchronizeStateToLiveTriangles(graph)
    assert.equal(graph.triangles.size, 0)
})
