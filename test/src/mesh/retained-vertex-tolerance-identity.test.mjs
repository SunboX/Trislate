import { MeshShapeTolerances } from '../../../src/mesh/sampler/wires/shape-tolerances.mjs'
import { BsplineWireTolerances } from '../../../src/mesh/sampler/bspline/wires/tolerances.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('shared wire tolerance state retains each repaired endpoint identity independently', () => {
    const edge = {
        id: 31,
        startVertexId: 41,
        endVertexId: 43,
        start: [0, 0, 0],
        end: [3, 2, 0],
        vertexTolerance: 0.037,
        vertexTolerances: [0.037, 0.000021]
    }
    const state = BsplineWireTolerances.createWireToleranceState([{ faceBoundEdges: [[edge]] }], { lengthUnitScale: 1 })
    assert.equal(state.vertexToleranceById.get(41), 0.037)
    assert.equal(state.vertexToleranceById.get(43), 0.000021)
    // Another owner's larger tolerance enlarges only the vertex it actually shares.
    BsplineWireTolerances.createWireToleranceState(
        [{ faceBoundEdges: [[{ ...edge, id: 37, vertexTolerances: [0.019, 0.000034] }]] }],
        { lengthUnitScale: 1 },
        state
    )
    assert.equal(state.vertexToleranceById.get(41), 0.037)
    assert.equal(state.vertexToleranceById.get(43), 0.000034)
})

test('meshing budgets see shared healed vertex tolerances before edge amplification', () => {
    const edges = [
        { id: 51, startVertexId: 61, endVertexId: 63, start: [0, 0, 0], end: [3, 0, 0], vertexTolerances: [0.037, 0.000021] },
        { id: 53, startVertexId: 63, endVertexId: 67, start: [3, 0, 0], end: [3, 2, 0], vertexTolerances: [0.000021, 0.000034] }
    ]
    const faces = [
        { id: 71, bounds: [{ edges: [edges[0]] }] },
        { id: 73, bounds: [{ edges: [edges[1]] }] }
    ]
    const maps = MeshShapeTolerances.buildShapeToleranceMaps(faces, new Map(), { lengthUnitScale: 1 })
    assert.equal(maps.vertexToleranceById.get(61), 0.037)
    assert.equal(maps.vertexToleranceById.get(63), 0.000021)
    assert.equal(maps.vertexToleranceById.get(67), 0.000034)
    assert.equal(MeshShapeTolerances.resolveFaceDeflection(faces[0], { ...maps, linearDeflection: 0.001 }), 0.074)
    assert.equal(MeshShapeTolerances.resolveFaceDeflection(faces[1], { ...maps, linearDeflection: 0.001 }), 0.001)
})
