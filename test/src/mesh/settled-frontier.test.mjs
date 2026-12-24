import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayBoundaryTriangles } from '../../../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { ReplayCavity } from '../../../src/mesh/sampler/bspline/polygons/cavity-replay.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import { PackedMap } from '../../../src/mesh/sampler/bspline/polygons/packed-tables.mjs'
import { ReplayStateExport } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'

const points = [[0, 0], [5, 0], [6, 3], [3, 5], [0, 4]]
const frontier = points.map((unused, index) => [index, (index + 1) % points.length])

test('a complete physical frontier has no fixed links, while sparse or reordered subsets preserve the actual difference', () => {
    const sparse = frontier.slice()
    delete sparse[1]
    for (const boundary of [frontier, frontier.slice().reverse(), sparse, [], [null]]) {
        const options = { constraintEdges: frontier, constraintBoundaryEdges: boundary, boundaryInsertionOrder: 'sum' }
        const full = ReplayBoundaryTriangles.buildBaseTriangulation(points, points, options)
        const owned = ReplayBoundaryTriangles.buildPrivateBaseTriangulation(points, points, options, true)
        assert.deepEqual(owned.replayState.fixedEdgeKeys, full.replayState.fixedEdgeKeys)
        assert.deepEqual([...owned.replayState.links], [...full.replayState.links])
        assert.deepEqual(owned.triangles, full.triangles)
        assert.deepEqual(owned.triangleOrders, full.triangleOrders)
        if (boundary === sparse) {
            assert.deepEqual(owned.replayState.fixedEdgeKeys, new Set(['1,2']))
        }
    }
})

test('only a closed, positively oriented Delaunay graph can skip boundary passes after vertex insertion', (t) => {
    const keys = t.mock.method(PackedMap, 'selectKeys')
    const constraints = BoundaryConstraintEdges.buildEdgeSet(points.length, frontier)
    for (const change of ['none', 'missing', 'negative', 'fixed', 'free']) {
        const graphs = [true, false].map((owned) => {
            const options = { constraintEdges: frontier, constraintBoundaryEdges: frontier, boundaryInsertionOrder: 'sum' }
            const { replayState } = ReplayBoundaryTriangles.buildPrivateBaseTriangulation(points, points, options, owned)
            const edge = replayState.links.get(1)
            if (change === 'missing') {
                ReplayLinks.deleteTriangle(replayState, edge.triangleIds[0])
            } else if (change === 'negative') {
                const triangle = replayState.triangles.get(edge.triangleIds[0])
                triangle.edgeOrientations[triangle.edgeIds.indexOf(edge.id)] = false
            } else if (change === 'fixed') {
                edge.fixed = true
            } else if (change === 'free') {
                edge.frontier = false
            }
            const before = keys.mock.callCount()
            ReplayCavity.applyReplayFrontierAdjust(points, points, replayState, null, constraints)
            assert.equal(keys.mock.callCount() === before, owned && change === 'none', change)
            return {
                links: [...replayState.links],
                triangles: ReplayStateExport.exportFlatTriangulation(replayState),
                queue: [...replayState.deletedLinkIds],
                cells: replayState.computedCircleSelection.cells
            }
        })
        assert.deepEqual(graphs[0], graphs[1], change)
    }
})
