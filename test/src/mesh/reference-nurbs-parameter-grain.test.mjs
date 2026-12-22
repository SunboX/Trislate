import { BsplineGridControls } from '../../../src/mesh/sampler/bspline/grids/trimmed-grid-controls.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('reference NURBS mandatory grain applies before the candidate window to short parameter lists', () => {
    // NURBS parameter filtering always appends the first
    // and final compacted entries, including a duplicated single survivor.
    assert.deepEqual(BsplineGridControls.filterSortedParameters([], 0.125, 0.25), [])
    assert.deepEqual(BsplineGridControls.filterSortedParameters([0.125], 0.125, 0.25), [0.125, 0.125])
    assert.deepEqual(BsplineGridControls.filterSortedParameters([0.125, 0.25], 0.125, 0.25), [0.125, 0.125])
    assert.deepEqual(BsplineGridControls.filterSortedParameters([0.125, 0.25], 0.0625, 0.25), [0.125, 0.25])
    assert.deepEqual(BsplineGridControls.filterSortedParameters([0, 0.125, 0.25, 0.375, 1], 0.125, 0.5), [0, 1])
})
