import assert from 'node:assert/strict'
import test from 'node:test'
import { haveCommonEdgeVertex } from '../../../src/brep/topology/wires/edge-common-vertex.mjs'

test('physical children of a split edge retain their generated shared vertex', () => {
    const first = {
        id: 1,
        physicalEdgeIdentity: 'first-piece',
        startVertexId: 2,
        endVertexId: 'generated-vertex',
        start: [0, 0, 0],
        end: [1, 0, 0]
    }
    const second = {
        id: 1,
        physicalEdgeIdentity: 'second-piece',
        startVertexId: 'generated-vertex',
        endVertexId: 3,
        start: [1, 0, 0],
        end: [2, 0, 0]
    }
    assert.equal(haveCommonEdgeVertex(first, second), true)
    assert.equal(haveCommonEdgeVertex(first, { ...first }), false)
    assert.equal(haveCommonEdgeVertex(first, { ...second, startVertexId: undefined }), false)
})
