import assert from 'node:assert/strict'
import test from 'node:test'
import { allocateBsplineSurfaceWireReplay } from '../../../src/mesh/sampler/bspline/wires/tolerances.mjs'
import { createUvNodeRegistry } from '../../../src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs'

/** Builds a closed rectangular pcurve wire with a deliberately shared first physical edge. */
function buildWire(offset, edgeId, range = [0, 1]) {
    const corners = [[0, offset], [1, offset], [1, offset + 1], [0, offset + 1]]
    const edges = corners.map((_, index) => ({
        id: index === 0 ? edgeId : 100 + offset * 10 + index,
        transferredParameterRange: index === 0 ? range : [0, 1],
        curveMatchesEdgeOrientation: true
    }))
    const chains = corners.map((corner, index) => ({
        sourceIndex: index,
        reversed: false,
        samples: [corner, corners[(index + 1) % corners.length]].map((uv) => ({ uv, position: [...uv, 0] }))
    }))
    return { edges, healedEdgeSampleChains: chains, classifierLoop: chains.map((chain) => chain.samples[0]), isOuterWire: offset === 0 }
}

/** Creates the shared face vertex tool used while visiting its wires. */
function createAllocation(wires) {
    return { wires, samples: [], registry: createUvNodeRegistry(1e-12, 1e-12) }
}

test('a physical edge registers every face pcurve before the next wire edge', () => {
    const outer = buildWire(0, 7)
    const inner = buildWire(2, 7)
    const allocation = createAllocation([outer, inner])
    const outerResult = allocateBsplineSurfaceWireReplay(outer, allocation)
    assert.deepEqual(allocation.samples.slice(0, 4).map((sample) => sample.uv), [[0, 0], [1, 0], [0, 2], [1, 2]])
    assert.equal(allocation.constraintEdges.length, 5)
    const innerResult = allocateBsplineSurfaceWireReplay(inner, allocation)
    assert.equal(allocation.samples.length, 8)
    assert.equal(allocation.constraintEdges.length, 8)
    assert.ok(outerResult.constraintEdges.includes(allocation.constraintEdges[0]))
    assert.ok(innerResult.constraintEdges.includes(allocation.constraintEdges[1]))
    assert.deepEqual(allocation.constraintEdges[1], [2, 3], 'The shared physical-edge queue retains its pcurve occurrence direction')
})

for (const [id, firstRange, secondRange] of [[0, [0, 1], [0, 1]], [null, [0, 1], [0, 1]], [7, [0, 1], [1, 2]]]) {
    test(`generated identities and replacement ranges retain independent pcurve allocation ${JSON.stringify([id, firstRange, secondRange])}`, () => {
        const outer = buildWire(0, id, firstRange)
        const inner = buildWire(2, id, secondRange)
        const allocation = createAllocation([outer, inner])
        allocateBsplineSurfaceWireReplay(outer, allocation)
        assert.equal(allocation.samples.length, 4)
        assert.ok(allocation.samples.every((sample) => sample.uv[1] <= 1))
        allocateBsplineSurfaceWireReplay(inner, allocation)
        assert.equal(allocation.samples.length, 8)
    })
}
