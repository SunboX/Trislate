import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayTriangles } from '../../../src/mesh/sampler/bspline/polygons/cavity-state.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { ReplayStateExport } from '../../../src/mesh/sampler/bspline/polygons/replay-state-export.mjs'

/**
 * Allocates shared and reversed links, two colliding packed buckets and one unattached free link.
 * @returns {import('../../../src/mesh/sampler/bspline/polygons/types.mjs').ReplayMesh} Fresh replay graph with allocation history.
 */
function makeDomain() {
    const state = ReplayTriangles.createState([[0, 1, 2], [2, 1, 3], [4, 5, 6], [5, 4, 7]], new Set(), null, [1, 32, 3232, 3264])
    ReplayTriangles.ensureLink(state, 20, 21, false)
    return state
}

test('flat active triangle set snapshots preserve oriented node indices, packed order, and ownership', () => {
    for (const plainDomain of [false, true]) {
        const state = makeDomain()
        if (plainDomain) {
            state.triangles = new Map(state.triangles)
        }
        const expected = { indices: [4, 5, 6, 0, 1, 2, 5, 4, 7, 2, 1, 3], triangleOrders: [3232, 1, 3264, 32] }
        const snapshot = ReplayInteriorInsertion.exportControlDomain(state)
        assert.deepEqual(snapshot, expected)
        assert.equal(state.deletedLinkIds.length, 1)
        snapshot.indices.fill(90)
        snapshot.triangleOrders.reverse()
        assert.deepEqual(ReplayStateExport.exportFlatTriangulation(state), expected)
    }
})

test('unreadable first and third link slots are excluded and retired in allocation order', () => {
    const state = makeDomain()
    const retired = []
    state.computedCircleSelection = { deleteTriangle: (id) => retired.push(id) }
    state.triangles.get(1).edgeIds[2] = 10000
    state.triangles.get(3232).edgeIds[0] = 10001
    const snapshot = ReplayInteriorInsertion.exportControlDomain(state)
    assert.deepEqual(snapshot, { indices: [5, 4, 7, 2, 1, 3], triangleOrders: [3264, 32] })
    assert.deepEqual(retired, [1, 3232])
    assert.deepEqual([...state.triangles.keys()], [32, 3264])
    assert.ok(state.deletedLinkIds.length > 0)
    assert.deepEqual(ReplayStateExport.exportFlatTriangulation(state), snapshot)
})

test('flat export consumes diagnostic triangle vertex readers that supply their own triplets', (t) => {
    const state = makeDomain()
    const nodes = [14, 17, 12]
    t.mock.method(ReplayStateExport, 'resolveTriangleNodes', () => nodes)
    const result = ReplayStateExport.exportFlatTriangulation(state)
    nodes[0] = 23
    assert.deepEqual(result.indices, [14, 17, 12, 14, 17, 12, 14, 17, 12, 14, 17, 12])
})
