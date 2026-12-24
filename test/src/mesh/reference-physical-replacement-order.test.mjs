import assert from 'node:assert/strict'
import test from 'node:test'
import { applySharedReplacements } from '../../../src/brep/placement/shared-edge-replacements.mjs'
import { AnalyticPhysicalWire } from '../../../src/mesh/sampler/wires/mesh-repair-tolerance-map.mjs'

/**
 * Creates one directed source or replacement edge with distinct endpoints.
 * @param {number} id Local edge identity.
 * @param {boolean} [forward=true] Source 3D curve orientation.
 * @returns {object} Minimal input for topology replacement wire expansion.
 */
function edge(id, forward = true) {
    return { id, sourceEdgeId: id, curveMatchesEdgeOrientation: forward,
        sameSense: forward, curveSameSense: true, startVertexId: id, endVertexId: id + 1 }
}

test('reversing parent wire order preserves nested children within each distinct occurrence after a worker copy', () => {
    const shared = edge(100)
    const source = { bounds: [{ edges: [shared, edge(200), edge(100, false)] }] }
    const replacements = new Map([
        [100, { physicalWire: true, forward: true, pieces: [edge(10), edge(11)] }],
        [10, { physicalWire: true, forward: true, pieces: [edge(1), edge(2)] }]
    ])
    const [bound] = structuredClone(applySharedReplacements(source, replacements)).bounds
    assert.deepEqual(bound.edges.map((item) => item.id), [1, 2, 11, 200, 1, 2, 11])
    const physical = { edges: bound.edges, sourceIndexes: bound.edges.map((_, index) => index) }
    assert.deepEqual(AnalyticPhysicalWire.orderPhysicalChildren(bound.edges, physical, false), [0, 1, 2, 3, 4, 5, 6])
    assert.deepEqual(AnalyticPhysicalWire.orderPhysicalChildren(bound.edges, physical, true), [4, 5, 6, 3, 0, 1, 2])
})

test('only the faces before the dividing one keep the curve of the whole edge for its parts', () => {
    const whole = { sourceCurve: {} }
    const source = { bounds: [{ edges: [{ ...edge(100), transferredOwnerPcurve: whole }] }] }
    const replacements = new Map([[100, { physicalWire: true, forward: true, pieces: [edge(10), edge(11)], faceIndex: 3 }]])
    for (const [faceIndex, expected] of [
        [2, whole],
        [4, undefined]
    ]) {
        const [bound] = applySharedReplacements(source, replacements, faceIndex).bounds
        assert.deepEqual(
            bound.edges.map((part) => part.transferredOwnerPcurve),
            [expected, expected]
        )
    }
})
