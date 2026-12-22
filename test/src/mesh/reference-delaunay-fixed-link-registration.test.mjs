import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { ReplayTriangles } from '../../../src/mesh/sampler/bspline/polygons/cavity-state.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('Delaunay link registration preserves free, frontier and fixed movability and signed link reuse', () => {
    const state = ReplayTriangles.createState([], new Set())
    const fixedKeys = new Set()
    state.fixedEdgeKeys = fixedKeys

    const free = ReplayTriangles.ensureLink(state, 0, 1, false)
    const frontier = ReplayTriangles.ensureLink(state, 1, 2, true)
    assert.equal(state.links.get(free).fixed, false)
    assert.equal(state.links.get(frontier).frontier, true)
    assert.equal(state.links.get(frontier).fixed, false)

    fixedKeys.add(BoundaryConstraintEdges.edgeKey(2, 3))
    const fixed = ReplayTriangles.ensureLink(state, 3, 2, false)
    const other = ReplayTriangles.ensureLink(state, 3, 4, false)
    assert.equal(state.links.get(fixed).frontier, false)
    assert.equal(state.links.get(fixed).fixed, true)
    assert.equal(state.links.get(other).fixed, false)
    assert.equal(ReplayTriangles.ensureLink(state, 2, 3, false), -fixed)
    assert.equal(ReplayTriangles.ensureLink(state, 2, 1, true), -frontier)
})
