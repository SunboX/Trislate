import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

for (const boundaryCount of [12, 47, 210]) {
    test(`optional replay diagnostics preserve the complete graph for ${boundaryCount} boundary nodes`, () => {
        const boundary = Array.from({ length: boundaryCount }, (_, index) => {
            const angle = (index / boundaryCount) * Math.PI * 2
            return [Math.cos(angle) * 9.7, Math.sin(angle) * 4.3]
        })
        const candidates = []
        for (let u = -6; u <= 6; u += 2) {
            for (let v = -2; v <= 2; v += 1) candidates.push([u + 0.13, v + 0.07])
        }
        const options = {
            constraintMode: 'replay',
            boundaryInsertionOrder: 'sum',
            interiorInsertionOrder: 'sum',
            preserveReplayTriangleOrder: true
        }
        const quiet = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, candidates, options)
        const traced = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, candidates, {
            ...options,
            collectReplayOutcomes: true,
            collectReplayDetails: true,
            debugBoundaryReplay: true
        })
        for (const key of ['positions', 'indices', 'triangleOrders']) assert.deepEqual(quiet[key], traced[key], key)
        assert.equal(quiet.replayOutcomes, undefined)
        assert.ok(traced.replayOutcomes.length > 0)
        for (const key of ['links', 'triangles', 'nodeLinks', 'linkIdsByKey']) {
            assert.deepEqual([...quiet.replayState[key]], [...traced.replayState[key]], key)
        }
        assert.deepEqual(quiet.replayState.triangles.computedEntries(), traced.replayState.triangles.computedEntries())
        assert.deepEqual([...quiet.replayState.deletedLinkIds], [...traced.replayState.deletedLinkIds])
        assert.deepEqual(quiet.replayState.computedCircleSelection.cells, traced.replayState.computedCircleSelection.cells)
        assert.deepEqual(quiet.replayState.computedCircleSelection.circles, traced.replayState.computedCircleSelection.circles)
    })
}

test('completed boundaries preserve constrained triangles, empty domains and continued circle binding', () => {
    const perimeter = [[0, 1], [1, 2], [2, 3], [3, 0]]
    const options = {
        constraintMode: 'replay',
        constraintEdges: [...perimeter, [0, 2]],
        constraintBoundaryEdges: perimeter,
        collectReplayOutcomes: true,
        debugBoundaryReplay: true
    }
    for (const [boundary, expectedTriangles] of [
        [[[0, 0], [3, 0], [4, 2], [0, 3]], [[0, 1, 2], [0, 2, 3]]],
        [[[0, 0], [2, 0], [3, 0], [5, 0]], []]
    ]) {
        const retained = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, [], options)
        const released = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, [], { ...options, retainReplayState: false })
        const triangles = []
        for (let index = 0; index < retained.indices.length; index += 3) {
            triangles.push(retained.indices.slice(index, index + 3).sort((left, right) => left - right))
        }
        assert.deepEqual(triangles.sort(), expectedTriangles)
        assert.deepEqual(retained.triangleOrders, released.triangleOrders)
        assert.deepEqual(retained.indices, released.indices)
        assert.deepEqual(retained.replayOutcomes, [])
        assert.equal(retained.boundaryReplay.length, boundary.length)
        assert.deepEqual(retained.boundaryReplay, released.boundaryReplay)
        assert.equal(released.replayState, undefined)

        // A later insertion reads the returned positions, including newly registered nodes.
        const selector = retained.replayState.computedCircleSelection
        const start = retained.positions.length
        retained.positions.push([0, 0], [2, 0], [0, 2])
        assert.ok(selector.bindTriangleNodes(retained.replayState.nextTriangleId, [start, start + 1, start + 2]))
        assert.deepEqual(selector.circles.get(retained.replayState.nextTriangleId).center, [1, 1])
    }
})
