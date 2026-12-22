import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('triangle containment uses stored link movability when its nodes disagree with the geometric edge', () => {
    const positions = [[0, 0], [10, 0], [0, 10]]
    const triangle = [0, 1, 2]
    const point = [1, 0.1]
    const edgeIds = [11, 12, 13]
    const links = new Map([
        [11, { frontier: true }],
        [12, { frontier: false }],
        [13, { frontier: false }]
    ])
    const options = { edgeIds, links, vertexMovability: 'free' }
    assert.equal(ReplayLinks.classifyTriangleContainment(positions, triangle, point, new Set(), options).outcome, 'skipped_frontier')

    links.get(11).frontier = false
    assert.equal(
        ReplayLinks.classifyTriangleContainment(positions, triangle, point, new Set([BoundaryConstraintEdges.edgeKey(0, 1)]), options).outcome,
        'inserted'
    )
})
