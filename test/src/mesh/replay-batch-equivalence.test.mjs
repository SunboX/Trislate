import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayInteriorInsertion } from '../../../src/mesh/sampler/bspline/polygons/interior-insertion.mjs'
import { ReplayLinkIndex } from '../../../src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs'
import { NodeLinkIncidence } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'
import { allocateInteriorNodeIndices } from '../../../src/mesh/sampler/bspline/polygons/interior-node-allocation.mjs'
import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import { ControlNodeInsertion } from '../../../src/mesh/sampler/bspline/refinement/control-node-insertion.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import { TriangleRefinement } from '../../../src/mesh/sampler/triangulation/triangle-refinement.mjs'

/**
 * Produces a repeatable pseudo-random sequence without fixture data.
 * @param {number} seed Initial state.
 * @returns {() => number} Generator of values in [0, 1).
 */
function randomSource(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 2 ** 32
    }
}

/**
 * Builds a synthetic star-shaped boundary loop.
 * @param {number} count Number of loop nodes.
 * @param {() => number} random Pseudo-random source.
 * @returns {number[][]} Counter-clockwise loop.
 */
function starLoop(count, random) {
    return Array.from({ length: count }, (_, index) => {
        const angle = (2 * Math.PI * index) / count
        const radius = 0.35 + 0.15 * random()
        return [0.5 + radius * Math.cos(angle), 0.5 + radius * Math.sin(angle)]
    })
}

/**
 * Reads the per-node link lists of a replay graph in node order.
 * @param {Map<number, number[]>|NodeLinkIncidence} nodeLinks Node adjacency of a graph.
 * @returns {Array<[number, number[]]>} Node and link IDs, sorted by node.
 */
function nodeLinkEntries(nodeLinks) {
    const entries = []
    nodeLinks.forEach((links, node) => {
        entries.push([node, [...links]])
    })
    return entries.sort((first, second) => first[0] - second[0])
}

test('compacting a privately owned control batch keeps it owned and answers like the published graph', () => {
    const random = randomSource(41)
    for (let trial = 0; trial < 6; trial += 1) {
        const boundary = starLoop(12 + trial * 3, random)
        const seeds = Array.from({ length: 4 }, () => [0.4 + 0.2 * random(), 0.4 + 0.2 * random()])
        // Duplicates and nodes outside the loop leave unused positions that compaction removes.
        const batch = Array.from({ length: 10 }, () => [0.3 + 0.4 * random(), 0.3 + 0.4 * random()])
        batch.push(seeds[0].slice(), [5, 5], batch[1].slice())
        const build = (retainReplayState) =>
            ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(boundary, seeds, null, 'bowyer_watson', 'replay', {
                retainReplayState
            })
        const owned = build('private')
        const published = build(true)
        assert.equal(ReplayLinkIndex.isOwned(owned.replayState), true)
        assert.equal(ReplayLinkIndex.isOwned(published.replayState), false)
        const insert = (triangulation) =>
            ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, triangulation, batch, {
                constraintMode: 'replay',
                consumeReplayState: true
            })
        const ownedResult = insert(owned)
        const publishedResult = insert(published)
        assert.deepEqual(ownedResult.positions, publishedResult.positions)
        assert.deepEqual(ownedResult.indices, publishedResult.indices)
        assert.deepEqual(ownedResult.triangleOrders, publishedResult.triangleOrders)

        const ownedState = ownedResult.replayState
        const publishedState = publishedResult.replayState
        assert.equal(ReplayLinkIndex.isOwned(ownedState), true, 'An owned graph must stay owned through compaction')
        assert.equal(ownedState.linkIdsByKey.size, 0)
        assert.deepEqual(nodeLinkEntries(ownedState.nodeLinks), nodeLinkEntries(publishedState.nodeLinks))
        for (const link of publishedState.links.values()) {
            assert.equal(ReplayLinkIndex.resolveId(ownedState, link.firstNode, link.lastNode), link.id)
            assert.equal(ReplayLinkIndex.resolveId(ownedState, link.lastNode, link.firstNode), link.id)
        }
        ReplayLinkIndex.release(ownedState)
        assert.equal(ReplayLinkIndex.isOwned(ownedState), false)
        assert.deepEqual([...ownedState.linkIdsByKey].sort(), [...publishedState.linkIdsByKey].sort())
    }
})

test('a graph without an endpoint index is not owned', () => {
    assert.equal(ReplayLinkIndex.isOwned({ links: new Map(), nodeLinks: new Map(), linkIdsByKey: new Map() }), false)
})

test('compacting a private-domain graph keeps its node-incidence table equal to the published adjacency', () => {
    const random = randomSource(1234)
    for (let trial = 0; trial < 4; trial += 1) {
        const boundary = starLoop(10 + trial * 4, random)
        const batch = Array.from({ length: 12 }, () => [0.35 + 0.3 * random(), 0.35 + 0.3 * random()])
        batch.push(batch[2].slice(), [4, -4])
        /**
         * Builds and compacts one control batch.
         * @param {boolean|'private'} retainReplayState Graph ownership requested from the base build.
         * @returns {object} Compacted triangulation with its replay graph.
         */
        const run = (retainReplayState) => {
            const base = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(boundary, [[0.5, 0.5]], null, 'bowyer_watson', 'replay', {
                retainReplayState
            })
            return ReplayInteriorInsertion.insertInteriorPointsIntoConstrainedTriangulation(boundary, base, batch, {
                constraintMode: 'replay',
                consumeReplayState: true
            })
        }
        const owned = StepMeshingScope.withPrivateStepMeshingInputs(() => run('private'))
        const published = run(true)
        assert.ok(owned.positions.length < boundary.length + 1 + batch.length, 'The batch must leave unused positions to compact')
        assert.ok(owned.replayState.nodeLinks instanceof NodeLinkIncidence, 'A private domain keeps compact node incidence')
        assert.equal(ReplayLinkIndex.isOwned(owned.replayState), true)
        assert.deepEqual(owned.indices, published.indices)
        assert.deepEqual(owned.triangleOrders, published.triangleOrders)
        assert.deepEqual(nodeLinkEntries(owned.replayState.nodeLinks), nodeLinkEntries(published.replayState.nodeLinks))
        for (const link of published.replayState.links.values()) {
            assert.equal(ReplayLinkIndex.resolveId(owned.replayState, link.lastNode, link.firstNode), link.id)
        }
    }
})

/**
 * Reference allocation that keys nodes by their formatted coordinates, as the former implementation did.
 * @param {number[][]} basePositions Positions before the batch.
 * @param {number[][]} interiorUvs Batch coordinates.
 * @returns {{positions: number[][], insertedIndices: number[], origins: number[]}} Positions, batch indices and origins.
 */
function stringKeyedAllocation(basePositions, interiorUvs) {
    const positions = basePositions.map((uv) => uv.slice())
    const registered = new Map()
    const origins = []
    positions.forEach((uv, index) => {
        const key = `${uv[0]},${uv[1]}`
        if (!registered.has(key)) {
            registered.set(key, index)
        }
        origins.push(registered.get(key))
    })
    const insertedIndices = interiorUvs.map((uv, candidateIndex) => {
        const key = `${uv[0]},${uv[1]}`
        const existing = registered.get(key)
        if (existing !== undefined) {
            return existing
        }
        const index = positions.length
        positions.push(uv.slice())
        registered.set(key, index)
        origins.push(basePositions.length + candidateIndex)
        return index
    })
    return { positions, insertedIndices, origins }
}

test('node reuse keyed by coordinate pairs matches formatted-coordinate keys, signed zeros and NaN included', () => {
    const base = [
        [0, 0],
        [-0, 0],
        [0.1, 0.2],
        [NaN, 1],
        [0.1, 0.2],
        [1e-300, -1e300]
    ]
    const batch = [[0, -0], [0.1, 0.2], [NaN, 1], [0.30000000000000004, 0.1], [0.3, 0.1], [0.30000000000000004, 0.1], [1e-300, -1e300]]
    const expected = stringKeyedAllocation(base, batch)
    const actual = allocateInteriorNodeIndices(
        base.map((uv) => uv.slice()),
        batch,
        true
    )
    assert.deepEqual(actual.positions, expected.positions)
    assert.deepEqual(actual.insertedIndices, expected.insertedIndices)
})

test('a control-pass lookup cache selects the same registrations as rebuilding the lookup for each pass', () => {
    const random = randomSource(7)
    for (const scale of [null, { rangeU: [-3, 5], rangeV: [0, 0.01] }]) {
        const initial = Array.from({ length: 80 }, () => [random(), random() * 0.01])
        const cachedRegistry = initial.map((uv) => uv.slice())
        const freshRegistry = initial.map((uv) => uv.slice())
        const cache = { lookup: null, registry: null, toleranceU: 0, toleranceV: 0, count: 0 }
        for (let pass = 0; pass < 5; pass += 1) {
            const candidates = Array.from({ length: 40 }, () => [random(), random() * 0.01])
            // Repeat registrations and near-coincident retries across passes.
            for (const uv of cachedRegistry.slice(-6)) {
                candidates.push(uv.slice(), [uv[0] + 1e-13, uv[1]])
            }
            const active = cachedRegistry.slice(0, 20)
            const cached = ControlNodeInsertion.retainNewControlUvs(candidates, 30, active, cachedRegistry, scale, null, cache)
            const fresh = ControlNodeInsertion.retainNewControlUvs(candidates, 30, active, freshRegistry, scale)
            assert.deepEqual(cached, fresh)
            assert.deepEqual(cachedRegistry, freshRegistry)
            assert.equal(cache.count, cachedRegistry.length)
        }
        // A registry that grew outside the method makes the cache rebuild its lookup.
        const outside = [0.123456, 0.00123456]
        cachedRegistry.push(outside.slice())
        freshRegistry.push(outside.slice())
        const cached = ControlNodeInsertion.retainNewControlUvs([outside], 1, [], cachedRegistry, scale, null, cache)
        const fresh = ControlNodeInsertion.retainNewControlUvs([outside], 1, [], freshRegistry, scale)
        assert.deepEqual(cached, fresh)
        assert.deepEqual(cachedRegistry, freshRegistry)
    }
})

test('a compacting control batch reports inserted candidates by 12-decimal keys and leaves its inputs unchanged', () => {
    const random = randomSource(321)
    const range = { rangeU: [0, 1], rangeV: [0, 1], deltaU: 1, deltaV: 1 }
    for (let trial = 0; trial < 4; trial += 1) {
        const loop = starLoop(9 + trial * 5, random)
        const seeds = Array.from({ length: 5 }, () => [0.4 + 0.2 * random(), 0.4 + 0.2 * random()])
        const base = ScaledConstraintTriangulation.triangulateScaledConstrainedPolygon(loop, seeds, range, 'bowyer_watson', 'replay', {
            retainReplayState: 'private'
        })
        assert.equal(base.predicateUsesRawUvs, true)
        const appended = Array.from({ length: 14 }, () => [0.3 + 0.4 * random(), 0.3 + 0.4 * random()])
        // An existing node, a coordinate printing like it, a repeated candidate and one outside the loop.
        appended.push(base.positions[loop.length].slice(), [base.positions[loop.length][0] + 1e-13, base.positions[loop.length][1]])
        appended.push(appended[3].slice(), [10, 10])
        const snapshot = {
            positions: base.positions.map((uv) => uv.slice()),
            computedScaledPositions: base.computedScaledPositions.map((uv) => uv.slice()),
            indices: base.indices.slice(),
            triangleOrders: base.triangleOrders.slice()
        }
        const scaled = appended.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, range))
        const active = new Set(base.indices)
        const baseKeys = new Set(
            base.computedScaledPositions.filter((uv, index) => index < loop.length || active.has(index)).map((uv) => TriangleRefinement.trimmedUvKey(uv))
        )
        const result = ControlNodeInsertion.insertInteriorUvsIntoScaledTriangulation(loop, base, appended, range, 'replay', {
            consumeReplayState: true,
            preserveReplayTriangleOrder: true
        })
        const resultKeys = new Set(result.computedScaledPositions.map((uv) => TriangleRefinement.trimmedUvKey(uv)))
        const expected = appended.filter((uv, index) => {
            const key = TriangleRefinement.trimmedUvKey(scaled[index])
            return resultKeys.has(key) && !baseKeys.has(key)
        })
        assert.deepEqual(result.insertedUvs, expected)
        assert.ok(expected.length > 0 && expected.length < appended.length)
        assert.deepEqual(base.positions, snapshot.positions)
        assert.deepEqual(base.computedScaledPositions, snapshot.computedScaledPositions)
        assert.deepEqual(base.indices, snapshot.indices)
        assert.deepEqual(base.triangleOrders, snapshot.triangleOrders)
        // Result buffers are owned by the result and alias no input.
        assert.notEqual(result.indices, base.indices)
        assert.notEqual(result.triangleOrders, base.triangleOrders)
        assert.notEqual(result.computedScaledPositions, base.computedScaledPositions)
        for (let index = 0; index < result.computedScaledPositions.length; index += 1) {
            assert.equal(result.computedScaledPositions[index].length, 2)
            assert.ok(!base.computedScaledPositions.includes(result.computedScaledPositions[index]))
        }
    }
})

