import assert from 'node:assert/strict'
import test from 'node:test'
import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { ReplayTriangles } from '../../../src/mesh/sampler/bspline/polygons/cavity-state.mjs'
import { ElementDomain } from '../../../src/mesh/sampler/bspline/polygons/element-domain.mjs'
import { IndexedLinkMap } from '../../../src/mesh/sampler/bspline/polygons/indexed-link-map.mjs'
import { ReplayLinks } from '../../../src/mesh/sampler/bspline/polygons/link-replay.mjs'
import { LiveReplayCleanup } from '../../../src/mesh/sampler/bspline/polygons/live-replay-cleanup.mjs'
import { NodeLinkIncidence } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'
import { ReplayStateExport } from '../../../src/mesh/sampler/bspline/polygons/replay-state-export.mjs'
import { ReplayLinkIndex } from '../../../src/mesh/sampler/bspline/polygons/replay-state-link-index.mjs'

/**
 * Deterministic 32-bit linear congruential generator.
 * @param {number} seed Initial state.
 * @returns {function(): number} Next unsigned 32-bit value per call.
 */
function generator(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state
    }
}

/**
 * Canonical unordered key of the reference model.
 * @param {number} first One endpoint.
 * @param {number} last Other endpoint.
 * @returns {string} Key shared by both orientations.
 */
function referenceKey(first, last) {
    return BoundaryConstraintEdges.edgeKey(Math.min(first, last), Math.max(first, last))
}

test('owned endpoint lookups behave like a Map under link churn, wide node ranges and unusual labels or IDs', () => {
    const next = generator(7)
    const nodePools = [
        () => next() % 40,
        () => next() % 5000,
        () => 2 ** 26 - (next() % 4),
        () => [-1, -0, 0.5, NaN, Infinity, 2 ** 26 + 1, 3][next() % 7]
    ]
    const idPools = [() => 1 + (next() % 100000), () => [2 ** 31, -0, 0, 1.5, -7, undefined][next() % 6]]
    const state = { links: new Map(), linkIdsByKey: new Map() }
    ReplayLinkIndex.rebuild(state, true)
    const reference = new Map()
    const live = []
    for (let step = 0; step < 60000; step++) {
        const pool = nodePools[next() % 16 === 0 ? 2 + (next() % 2) : next() % 2]
        if (live.length > 0 && next() % 5 < 2) {
            const [link] = live.splice(next() % live.length, 1)
            ReplayLinkIndex.unregister(state, link)
            reference.delete(referenceKey(link.firstNode, link.lastNode))
        } else {
            const link = { id: next() % 25 === 0 ? idPools[1]() : idPools[0](), firstNode: pool(), lastNode: pool() }
            ReplayLinkIndex.register(state, link)
            reference.set(referenceKey(link.firstNode, link.lastNode), link.id)
            live.push(link)
        }
        if (step % 7 === 0) {
            const probe = live.length > 0 && next() % 2 === 0 ? live[next() % live.length] : { firstNode: pool(), lastNode: pool() }
            const expected = reference.get(referenceKey(probe.firstNode, probe.lastNode))
            assert.ok(Object.is(ReplayLinkIndex.findStoredId(state, probe.lastNode, probe.firstNode), expected))
            assert.ok(Object.is(ReplayLinkIndex.resolveId(state, probe.firstNode, probe.lastNode), expected))
        }
    }
    for (const [key, id] of reference) {
        const [first, last] = key.split(',').map(Number)
        assert.ok(Object.is(ReplayLinkIndex.findStoredId(state, first, last), id), key)
    }
})

test('endpoint chains grow across large recycled link IDs and vertices like the published adjacency Map', () => {
    const next = generator(19)
    const incidence = new NodeLinkIncidence()
    /** @type {Map<number, number[]>} */
    const reference = new Map()
    const live = new Map()
    let nextId = 1
    const freeIds = []
    for (let step = 0; step < 40000; step++) {
        if (live.size > 0 && next() % 9 < 4) {
            const ids = [...live.keys()]
            const id = ids[next() % ids.length]
            const [first, last] = live.get(id)
            live.delete(id)
            freeIds.push(id)
            for (const [vertex, side] of [
                [first, 0],
                [last, 1]
            ]) {
                if (side === 1 && first === last) {
                    continue
                }
                incidence.remove(vertex, id, side)
                const remaining = (reference.get(vertex) ?? []).filter((entry) => entry !== id)
                if (remaining.length > 0) {
                    reference.set(vertex, remaining)
                } else {
                    reference.delete(vertex)
                }
            }
        } else {
            const id = freeIds.length > 0 && next() % 3 !== 0 ? freeIds.shift() : nextId++ * (next() % 50 === 0 ? 37 : 1)
            if (live.has(id)) {
                continue
            }
            const first = next() % 3000
            const last = next() % 8 === 0 ? first : next() % 90000
            live.set(id, [first, last])
            incidence.append(first, id, 0)
            if (last !== first) {
                incidence.append(last, id, 1)
            }
            for (const vertex of first === last ? [first] : [first, last]) {
                const list = reference.get(vertex) ?? []
                if (!list.includes(id)) {
                    list.push(id)
                }
                reference.set(vertex, list)
            }
        }
        if (step % 997 === 0) {
            assert.deepEqual([...incidence.keys()], [...reference.keys()])
            assert.deepEqual(incidence.copyToMap(), reference)
            // Reading one vertex materializes only that list.
            const vertex = [...reference.keys()][next() % Math.max(1, reference.size)]
            if (vertex !== undefined) {
                assert.deepEqual(incidence.get(vertex), reference.get(vertex))
            }
        }
    }
    assert.deepEqual(new Map(incidence), reference)
    assert.deepEqual(incidence.publish(), reference)
})

/**
 * Creates an empty private replay graph shaped like the polygon insertion state.
 * @returns {object} Graph with indexed links, endpoint chains and a page-backed element domain.
 */
function createPrivateGraph() {
    const state = {
        links: new IndexedLinkMap(),
        linkIdsByKey: new Map(),
        nodeLinks: new NodeLinkIncidence(),
        triangles: new ElementDomain(),
        deletedLinkIds: [],
        nextLinkId: 1,
        nextTriangleId: 1,
        computedCircleSelection: null
    }
    ReplayLinkIndex.rebuild(state, true)
    return state
}

test('recycled link IDs answer with the new link through every lookup, like a substituted indexed slot', () => {
    const next = generator(23)
    const state = createPrivateGraph()
    LiveReplayCleanup.beginCleanup(state)
    /** @type {Map<string, {id: number, firstNode: number, lastNode: number, frontier: boolean}>} */
    const reference = new Map()
    const queue = []
    let nextId = 1
    for (let step = 0; step < 20000; step++) {
        const live = [...reference.values()].filter((link) => !link.frontier)
        if (live.length > 0 && next() % 5 < 2) {
            const link = live[next() % live.length]
            ReplayLinks.removeLink(state, link.id)
            reference.delete(referenceKey(link.firstNode, link.lastNode))
            queue.push(link.id)
        } else {
            const first = next() % 60
            const last = next() % 60
            const frontier = next() % 7 === 0
            const key = referenceKey(first, last)
            const existing = reference.get(key)
            const info = ReplayTriangles.ensureLink(state, first, last, frontier)
            if (existing) {
                existing.frontier ||= frontier
                assert.equal(info, existing.firstNode === first && existing.lastNode === last ? existing.id : -existing.id)
            } else {
                const id = queue.length > 0 ? queue.shift() : nextId++
                assert.equal(info, id)
                reference.set(key, { id, firstNode: first, lastNode: last, frontier })
            }
        }
    }
    assert.equal(state.links.size, reference.size)
    for (const link of reference.values()) {
        const stored = state.links.get(link.id)
        assert.deepEqual(
            { id: stored.id, firstNode: stored.firstNode, lastNode: stored.lastNode, frontier: stored.frontier, deleted: stored.deleted },
            { ...link, deleted: false }
        )
        assert.deepEqual(stored.triangleIds, [])
        assert.equal(ReplayLinkIndex.findStoredId(state, link.lastNode, link.firstNode), link.id)
        assert.ok(state.nodeLinks.get(link.firstNode).includes(link.id))
    }
    // The tracker removes exactly the empty free links of their current lives. It may also revisit a
    // retained deleted slot, which mesh link removal ignores, but never a recycled ID's former life.
    const removed = []
    LiveReplayCleanup.synchronizeTrackedReplay(state, (graph, id) => {
        if (!graph.links.get(id).deleted) {
            removed.push(id)
        }
        ReplayLinks.removeLink(graph, id)
    })
    const expected = [...reference.values()].filter((link) => !link.frontier).map((link) => link.id)
    assert.deepEqual(new Set(removed), new Set(expected))
    assert.equal(state.links.size, reference.size - expected.length)
})

test('flat element domain exports equal the flattened nested export across extended, deleted and published domains', () => {
    const next = generator(41)
    for (const publishAt of [Infinity, 2500, 4100]) {
        const state = createPrivateGraph()
        const created = []
        for (let step = 0; step < 5200; step++) {
            if (created.length > 10 && next() % 6 === 0) {
                const [triangleId] = created.splice(next() % created.length, 1)
                const loopEdges = new Map()
                ReplayLinks.deleteTriangle(state, triangleId, loopEdges)
                ReplayLinks.cleanupLoopEdges(state, loopEdges)
            } else {
                // Disjoint node triplets keep every link at one element; a manifold link has at most two.
                const base = 3 * step
                created.push(ReplayTriangles.addTriangleFromNodes(state, [base, base + 1, base + 2], new Set()))
            }
            if (step === publishAt) {
                state.triangles.publish()
            }
        }
        const nested = ReplayStateExport.exportTriangulation(state)
        const flat = ReplayStateExport.exportFlatTriangulation(state)
        assert.deepEqual(flat, { indices: nested.triangles.flat(), triangleOrders: nested.triangleOrders })
        // Each export owns its arrays.
        flat.indices.fill(-1)
        flat.triangleOrders.length = 0
        assert.deepEqual(ReplayStateExport.exportFlatTriangulation(state), {
            indices: nested.triangles.flat(),
            triangleOrders: nested.triangleOrders
        })
    }
})

test('endpoints outside the typed chain bounds keep their lists through the published form', () => {
    const incidence = new NodeLinkIncidence()
    incidence.append(4, 1, 0)
    incidence.append(9, 1, 1)
    incidence.append(4, 2, 0)
    incidence.append(2 ** 27, 2, 1)
    incidence.append(1.5, 3, 0)
    incidence.append(4, 3, 1)
    incidence.remove(4, 2, 0)
    incidence.remove(2 ** 27, 9, 1)
    incidence.append(-1, 4, 0)
    assert.deepEqual(
        incidence.copyToMap(),
        new Map([
            [4, [1, 3]],
            [9, [1]],
            [2 ** 27, [2]],
            [1.5, [3]],
            [-1, [4]]
        ])
    )
    // A never-appended fractional or negative slot is not mistaken for a chained endpoint.
    const chained = new NodeLinkIncidence()
    chained.append(3, 5, 0)
    chained.remove(3, 0.25, 0)
    chained.remove(3, -4, 1)
    assert.deepEqual(chained.get(3), [5])
})
