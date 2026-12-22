import assert from 'node:assert/strict'
import test from 'node:test'
import { transferPlanarSplitRange } from '../../../src/brep/planar/wires/split-range-transfer.mjs'

/** Builds the shared parameterization edge state captured from reference shifted-knot transfer. */
function shiftedRangeEdge() {
    return {
        range: [-8.924999999999999, 10.924999999999999],
        sharedParameter: true,
        sourceEdge: {},
        curve: { type: 'line' },
        pcurve: { type: 'line' }
    }
}

test('reference fast range transfer reconstructs both child endpoints on shifted parameter domains', () => {
    const edge = shiftedRangeEdge()
    const cut = -1.1272500000000008
    const tolerance = 1.0000009999954489e-5
    // The transfer copies the edge interval even when
    // it skips projection. These
    // raw values were traced from a generated quadratic with knots [-12, 13].
    assert.deepStrictEqual(transferPlanarSplitRange(edge, [edge.range[0], cut], tolerance, null, 1), [edge.range[0], -1.12725])
    assert.deepStrictEqual(transferPlanarSplitRange(edge, [cut, edge.range[1]], tolerance, null, 1), [-1.12725, edge.range[1]])
})
