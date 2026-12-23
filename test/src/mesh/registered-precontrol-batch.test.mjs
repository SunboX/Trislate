import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { StructuredBsplinePolygon } from '../../../src/mesh/sampler/bspline/polygons/sample.mjs'
import { BsplinePrecontrol } from '../../../src/mesh/sampler/bspline/refinement/precontrol-and-scale.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { createUvNodeRegistry } from '../../../src/mesh/sampler/triangulation/mutable-triangle-edge-index.mjs'

const boundary = [[0, 0], [1, 0], [1, 1], [0, 1]]
const range = { rangeU: [0, 1], rangeV: [0, 1], deltaU: 1, deltaV: 1 }

/** Runs the actual reference face registry and range-node batch on an isolated frontier. */
function insertRangeNodes(seeds, debug, ordering) {
    const registry = createUvNodeRegistry(2e-8, 2e-8)
    for (const uv of boundary) registry.register(uv)
    const replay = []
    const result = BsplinePrecontrol.retainPreControlInteriorUvs(
        boundary, seeds, range, replay, 'bowyer_watson', 'replay', undefined, ordering,
        null, 'sum', undefined, undefined, false, true, true, debug, true, 'stored', null, undefined,
        true, null, (uv) => registry.register(uv)
    )
    return { ...result, replay }
}

for (const ordering of ['source', 'sum']) {
    test(`range-node replay preserves reference ID retries and independent snapshots in ${ordering} order`, () => {
        const nearCenter = [0.5 + Number.EPSILON, 0.5]
        const seeds = [[0.5, 0.5], [0.25, 0.75], nearCenter, [0, 0], [0.5, 0]]
        const plain = insertRangeNodes(seeds, false, ordering)
        const traced = insertRangeNodes(seeds, true, ordering)
        assert.deepEqual(plain.triangulation.positions, traced.triangulation.positions)
        assert.deepEqual(plain.triangulation.indices, traced.triangulation.indices)
        assert.deepEqual(plain.triangulation.triangleOrders, traced.triangulation.triangleOrders)
        assert.deepEqual(plain.interiorUvs, traced.interiorUvs)
        assert.deepEqual(plain.replay, traced.replay.map(({ uv, outcome }) => ({ uv, outcome })))
        assert.equal(traced.replay.length, seeds.length)
        const centerRetries = traced.replay.filter(({ uv }) => uv[0] === 0.5 && uv[1] === 0.5)
        assert.equal(centerRetries.length, 2)
        assert.ok(centerRetries.every(({ outcome }) => outcome === 'inserted'))
        assert.equal(plain.interiorUvs.filter(([u, v]) => u === 0.5 && v === 0.5).length, 1)
        assert.ok(traced.replay.some(({ uv, outcome }) => uv[0] === 0.5 && uv[1] === 0 && outcome.startsWith('skipped')))
        assert.notEqual(centerRetries[0].positions[0], centerRetries[1].positions[0])
        assert.notEqual(centerRetries[0].indices, centerRetries[1].indices)
    })
}

test('registered insertion reports live incidence before each attempt and leaves a forked input independent', () => {
    const initial = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, [], { constraintMode: 'replay', cleanupAtEnd: false })
    const originalIndices = initial.indices.slice()
    const attempts = []
    const result = ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, initial, [[0.5, 0.5], [0.25, 0.75], [0.5, 0.5]], {
        constraintMode: 'replay',
        cleanupAtEnd: false,
        registeredNodeIndices: [4, 5, 4],
        interiorInsertionOrder: 'source',
        captureReplayNode(state, attempt, wasActive) {
            assert.notEqual(state, initial.replayState)
            attempts.push([attempt.pointIndex, attempt.outcome, wasActive])
        }
    })
    assert.deepEqual(attempts, [[4, 'inserted', false], [5, 'inserted', false], [4, 'inserted', true]])
    assert.deepEqual(initial.indices, originalIndices)
    assert.equal(initial.positions.length, boundary.length)
    assert.equal(result.positions.length, boundary.length + 2)
})
