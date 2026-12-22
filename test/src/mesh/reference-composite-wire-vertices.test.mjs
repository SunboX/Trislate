import { CompositeWireVertices } from '../../../src/brep/topology/wires/composite-wire-vertices.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Creates one translated source line with its physical retained interval. */
function edge(id, start, end) {
    const direction = end.map((value, axis) => value - start[axis])
    const length = Math.hypot(...direction)
    return {
        id,
        sourceKind: 'curve_bounded_surface',
        curveType: 'LINE',
        sameSense: true,
        curveMatchesEdgeOrientation: true,
        curve: {
            name: 'LINE',
            linkedArgs: [
                '',
                { name: 'CARTESIAN_POINT', linkedArgs: ['', start] },
                { name: 'VECTOR', linkedArgs: ['', { name: 'DIRECTION', linkedArgs: ['', direction] }, 1] }
            ]
        },
        start: start.slice(),
        end: end.slice(),
        transferredParameterRange: [0, length]
    }
}

test('composite wire connectivity repair combines nearby working-unit vertices and preserves source intervals', () => {
    const first = edge(-1, [0, 0, 0], [1, 0, 0])
    const second = edge(-2, [1 + 1e-8, 0, 0], [2, 0, 0])
    const ranges = [first, second].map((entry) => entry.transferredParameterRange.slice())
    const face = { sourceKind: 'curve_bounded_surface', bounds: [{ compositeClosed: false, edges: [first, second] }] }
    CompositeWireVertices.healWireVertices([face], { lengthUnitScale: 25.4, modelPrecision: 1e-5 })
    assert.equal(first.endVertexId, second.startVertexId)
    assert.deepEqual(first.end, second.start)
    assert.ok(Math.abs(first.end[0] - (1 + 5e-9)) < 1e-15)
    assert.ok(first.transferredVertexTolerances[1] > 1e-7 / 25.4)
    assert.deepEqual(
        [first, second].map((entry) => entry.transferredParameterRange),
        ranges
    )
    const snapshot = JSON.stringify(face)
    CompositeWireVertices.healWireVertices([face], { lengthUnitScale: 25.4, modelPrecision: 1e-5 })
    assert.equal(JSON.stringify(face), snapshot)
})

test('composite wire reordering measures all three spatial coordinates and reverses source occurrences', () => {
    const face = {
        sourceKind: 'curve_bounded_surface',
        bounds: [
            {
                compositeClosed: false,
                edges: [edge(-1, [0, 0, 0], [0, 0, 1]), edge(-2, [0, 0, 3], [0, 0, 2]), edge(-3, [0, 0, 1], [0, 0, 2])]
            }
        ]
    }
    CompositeWireVertices.healWireVertices([face], { lengthUnitScale: 1, modelPrecision: 1e-5 })
    const edges = face.bounds[0].edges
    assert.deepEqual(
        edges.map((entry) => entry.id),
        [-1, -3, -2]
    )
    assert.deepEqual(
        edges.map((entry) => [entry.start[2], entry.end[2]]),
        [
            [0, 1],
            [1, 2],
            [2, 3]
        ]
    )
    assert.equal(edges[2].curveMatchesEdgeOrientation, false)
    assert.equal(edges[0].endVertexId, edges[1].startVertexId)
    assert.equal(edges[1].endVertexId, edges[2].startVertexId)
})

test('composite connection keeps gaps beyond transfer precision and leaves B-Rep vertices unchanged', () => {
    const a = edge(-1, [0, 0, 0], [1, 0, 0])
    const b = edge(-2, [1.1, 0, 0], [2, 0, 0])
    const face = { sourceKind: 'curve_bounded_surface', bounds: [{ compositeClosed: false, edges: [a, b] }] }
    const brep = { sourceKind: 'brep', bounds: [{ edges: [edge(1, [3, 0, 0], [4, 0, 0])] }] }
    const snapshot = JSON.stringify(brep)
    CompositeWireVertices.healWireVertices([face, brep], { lengthUnitScale: 1, modelPrecision: 1e-5 })
    assert.notEqual(a.endVertexId, b.startVertexId)
    assert.equal(JSON.stringify(brep), snapshot)
})

test('a reversed closed source curve retains the vertex at the start of its natural interval', () => {
    const item = edge(-1, [0, 0, 0], [1e-8, 0, 0])
    item.start = [1e-8, 0, 0]
    item.end = [0, 0, 0]
    item.curveMatchesEdgeOrientation = false
    const face = { sourceKind: 'curve_bounded_surface', bounds: [{ compositeClosed: true, edges: [item] }] }
    CompositeWireVertices.healWireVertices([face], { lengthUnitScale: 1, modelPrecision: 1e-5 })
    assert.deepEqual(item.start, [0, 0, 0])
    assert.deepEqual(item.end, [0, 0, 0])
    assert.equal(item.startVertexId, item.endVertexId)
})
