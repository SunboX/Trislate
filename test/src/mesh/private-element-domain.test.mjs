import assert from 'node:assert/strict'
import test from 'node:test'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { ElementDomain } from '../../../src/mesh/sampler/bspline/polygons/element-domain.mjs'
import { PackedMap } from '../../../src/mesh/sampler/bspline/polygons/packed-tables.mjs'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'

test('private Delaun slots preserve reference domain order through removal, first-bucket collisions and out-of-order allocation', () => {
    for (const last of [31, 64, 1000, 3231, 3232, 3500]) {
        const indexed = new ElementDomain()
        const ordinary = new PackedMap()
        for (let id = 1; id <= last; id++) {
            indexed.append(id, id + 1, -id, 2)
            ordinary.set(id, { id, edgeIds: [id + 1, id, 2], edgeOrientations: [true, false, true] })
            if (id % 3 === 0) {
                assert.equal(indexed.delete(id - 1), ordinary.delete(id - 1))
            }
        }
        const retained = indexed.get(1)
        assert.equal(indexed.get(1), retained)
        assert.equal(indexed.page(1), null)
        retained.edgeIds[0] = 4097
        ordinary.get(1).edgeIds[0] = 4097
        assert.equal(indexed.has(0), false)
        assert.equal(indexed.get(2), undefined)
        indexed.append(2, -9, 6, -3)
        ordinary.set(2, { id: 2, edgeIds: [9, 6, 3], edgeOrientations: [false, true, false] })
        const published = indexed.publish()
        assert.equal(published.bucketCount, ordinary.bucketCount)
        assert.equal(published.get(1), retained)
        assert.deepEqual([...published], [...ordinary])
        assert.deepEqual(published.computedEntries(), ordinary.computedEntries())
        assert.equal(indexed.publish(), published)
    }
})

test('an emptied compact domain retains its reference allocation and yields independently editable triangle arrays', () => {
    const indexed = new ElementDomain()
    indexed.append(1, 4, -5, 3)
    const page = indexed.page(1)
    assert.deepEqual(Array.from(page.subarray(3, 6)), [4, -5, 3])
    assert.equal(indexed.delete(1), true)
    assert.equal(indexed.delete(1), false)
    assert.equal(indexed.size, 0)
    assert.equal(indexed.page(1), null)
    const result = indexed.publish()
    assert.equal(result.bucketCount, 101)
    result.set(100, { id: 100, edgeIds: [1, 7, 3], edgeOrientations: [true, true, false] })
    assert.equal(indexed.get(100), result.get(100))
})

test('signed-link seed classification agrees with the ordinary Delaun containment reader across tolerances, orientations and edge movabilities', () => {
    const triangle = [0, 1, 2]
    const ids = [1, 2, 3]
    for (const positions of [
        [[0, 0], [2, 0], [0, 2]],
        [[0, -0], [2e-10, 0], [0, 1]],
        [[-2e80, -1e80], [-0, 0], [1e80, 2e80]]
    ]) {
        for (let signs = 0; signs < 8; signs++) {
            const indexed = new ElementDomain()
            const edges = ids.map((id) => signs & (1 << (id - 1)) ? -id : id)
            indexed.append(1, ...edges)
            for (let frontiers = 0; frontiers < 8; frontiers++) {
                const links = new Map()
                for (let side = 0; side < 3; side++) {
                    const next = (side + 1) % 3
                    links.set(ids[side], {
                        firstNode: edges[side] > 0 ? side : next,
                        lastNode: edges[side] > 0 ? next : side,
                        frontier: Boolean(frontiers & (1 << side))
                    })
                }
                for (const point of [...positions, [1, 0], [0.01, 0.01], [0.5, 0.5], [3, -2], [NaN, 0]]) {
                    for (const free of [true, false]) {
                        for (const tolerance of [undefined, 0, 1e-12, 0.1]) {
                            const ordinary = ReplayLinks.classifyTriangleContainment(positions, triangle, point, new Set(), {
                                edgeIds: ids, links, vertexMovability: free ? 'free' : 'frontier', squaredTolerance: tolerance
                            })
                            const actual = ReplayLinks.classifyIndexedSeed(indexed.page(1), 3, links, positions, point, free, tolerance)
                            assert.equal(actual, ordinary.contains ? (ordinary.outcome === 'skipped_frontier' ? -1 : 1) : 0)
                        }
                    }
                }
            }
        }
    }
})

test('private polygon insertion publishes the same writable domain, deleted links, circle cells and node adjacency as ordinary replay', () => {
    const boundary = [[0, 0], [8, 0], [9, 3], [6, 4], [8, 7], [1, 8], [-1, 3]]
    const inside = [[1, 2], [4, 0.2], [2, 5], [5, 3], [4.5, 6], [3, 3]]
    const positions = [...boundary, ...inside]
    const args = [boundary, inside, positions, { boundaryInsertionOrder: 'sum', interiorInsertionOrder: 'sum' }]
    const ordinary = ReplayInteriorInsertion.triangulateReplayConstrainedPolygon(...args)
    const compact = StepMeshingScope.withPrivateStepMeshingInputs(() => ReplayInteriorInsertion.triangulateReplayConstrainedPolygon(...args))
    assert.deepEqual(compact.indices, ordinary.indices)
    assert.deepEqual(compact.triangleOrders, ordinary.triangleOrders)
    const left = compact.replayState
    const right = ordinary.replayState
    assert.equal(Object.getPrototypeOf(left.triangles), PackedMap.prototype)
    assert.equal(Object.getPrototypeOf(left.nodeLinks), Map.prototype)
    for (const key of ['nextLinkId', 'nextTriangleId', 'linkIdsByKey', 'nodeLinks', 'triangles']) {
        assert.deepEqual(left[key], right[key])
    }
    assert.deepEqual([...left.deletedLinkIds], [...right.deletedLinkIds])
    for (let id = 1; id < left.nextLinkId; id++) {
        assert.deepEqual(left.links.get(id), right.links.get(id))
    }
    assert.deepEqual(left.triangles.computedEntries(), right.triangles.computedEntries())
    assert.deepEqual([...left.computedCircleSelection.cells], [...right.computedCircleSelection.cells])
    assert.deepEqual(left.computedCircleSelection.circles, right.computedCircleSelection.circles)
})

test('compact elements are confined to private polygon reads without replay observers', () => {
    const boundary = [[0, 0], [4, 0], [5, 2], [2, 5], [0, 3]]
    const positions = [...boundary, [2, 2]]
    const original = ElementDomain.prototype.append
    let allocations = 0
    try {
        ElementDomain.prototype.append = function (...args) {
            allocations++
            return original.apply(this, args)
        }
        ReplayInteriorInsertion.triangulateReplayConstrainedPolygon(boundary, [[2, 2]], positions)
        assert.equal(allocations, 0)
        StepMeshingScope.withPrivateStepMeshingInputs(() => {
            ReplayInteriorInsertion.triangulateReplayConstrainedPolygon(boundary, [[2, 2]], positions, { collectReplayOutcomes: true })
            assert.equal(allocations, 0)
            ReplayInteriorInsertion.triangulateReplayConstrainedPolygon(boundary, [[2, 2]], positions)
            assert.ok(allocations > 0)
            const privateAllocations = allocations
            StepMeshingScope.exposeGeometry()
            ReplayInteriorInsertion.triangulateReplayConstrainedPolygon(boundary, [[2, 2]], positions)
            assert.equal(allocations, privateAllocations)
        })
    } finally {
        ElementDomain.prototype.append = original
    }
})
