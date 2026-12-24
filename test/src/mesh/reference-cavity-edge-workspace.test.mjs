import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { CavityEdges, CavityElements, IntegerDataMap } from '../../../src/mesh/sampler/bspline/polygons/cavity-edge-workspace.mjs'
import { ElementDomain } from '../../../src/mesh/sampler/bspline/polygons/element-domain.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('cavity edge toggles preserve insertion, removal, rehashing and signed iteration order', async () => {
    const referenceBuild = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)()
    const edges = CavityEdges.acquire({})
    const operations = []
    const signs = new Map()
    /** Removes a triangle and reinserts edges that are already present. */
    function toggle(key, positive) {
        operations.push({ operation: 'add', value: key })
        const present = signs.has(key)
        assert.equal(edges.has(key), present)
        assert.equal(edges.toggle(key, positive), present)
        if (present) {
            operations.push({ operation: 'remove', value: key })
            signs.delete(key)
        } else {
            signs.set(key, positive)
        }
    }
    /** Reads the reference hash table after the same sequence of insertions and removals. */
    function compare() {
        const expected = referenceBuild.TraceIntegerDataMap(operations)
        assert.ok(expected.success)
        assert.deepEqual(edges.computedEntries(), expected.order.map((key) => [key, signs.get(key)]))
    }
    for (const [key, sign] of [[102, false], [1, true], [203, true], [1, false], [1, false]]) {
        toggle(key, sign)
        compare()
    }
    for (let i = 0; i < 99; i++) toggle(10000 + 101 * i, i % 3 !== 0)
    compare()
    toggle(1, true)
    compare()
    for (let i = 0; i < 1150; i++) toggle(50000 + 37 * i, i % 2 === 0)
    for (let i = 0; i < 240; i++) toggle(50000 + 37 * i, false)
    compare()
    edges.release()
})

test('cavity workspaces preserve independent nested insertions, escaped snapshots and mutable foreign records', () => {
    const state = {}
    const outer = CavityEdges.acquire(state)
    outer.toggle(102, false)
    const snapshot = outer.computedEntries()
    const inner = CavityEdges.acquire(state)
    assert.notEqual(inner, outer)
    assert.deepEqual(inner.computedEntries(), [])
    inner.toggle(1, true)
    inner.release()
    assert.deepEqual(outer.computedEntries(), [[102, false]])
    outer.release()
    const next = CavityEdges.acquire(state)
    assert.equal(next, outer)
    assert.deepEqual(next.computedEntries(), [])
    const ordinary = new IntegerDataMap()
    for (const [key, value] of [[5, true], [23, false], [0, false], [-1, true], [7, undefined], [0, false], [5, false], [23, 4], [4.5, 'positive']]) {
        const present = ordinary.has(key)
        ordinary.set(key, value)
        if (present) ordinary.delete(key)
        assert.equal(next.toggle(key, value), present)
        assert.deepEqual(next.computedEntries(), ordinary.computedEntries())
    }
    assert.deepEqual(snapshot, [[102, false]])
    next.release()
    assert.equal(CavityEdges.acquire(state).has(5), false)
})

test('a full first bucket table retains reference order after repeated cancellation and rebinding', async () => {
    const referenceBuild = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)()
    const edges = CavityEdges.acquire({})
    const operations = []
    const signs = new Map()
    // Accumulate canceled insertion slots while leaving every reference bucket empty.
    for (let index = 1; index <= 300; index++) {
        edges.toggle(index, true)
        edges.toggle(index, false)
        operations.push({ operation: 'add', value: index }, { operation: 'add', value: index }, { operation: 'remove', value: index })
    }
    assert.deepEqual(edges.computedEntries(), [])
    // Fill the same bucket until the next insertion will trigger a rehash.
    for (let index = 1; index <= 102; index++) {
        const key = 101 * index
        edges.toggle(key, index % 2 === 0)
        operations.push({ operation: 'add', value: key })
        signs.set(key, index % 2 === 0)
    }
    const oracle = referenceBuild.TraceIntegerDataMap(operations)
    assert.equal(oracle.nbBuckets, 101)
    const snapshot = edges.computedEntries()
    assert.deepEqual(snapshot, oracle.order.map((key) => [key, signs.get(key)]))
    assert.deepEqual(edges.computedEntries(), snapshot)
    edges.toggle(102, true)
    operations.push({ operation: 'add', value: 102 })
    signs.set(102, true)
    const grown = referenceBuild.TraceIntegerDataMap(operations)
    assert.ok(grown.nbBuckets > oracle.nbBuckets)
    assert.deepEqual(edges.computedEntries(), grown.order.map((key) => [key, signs.get(key)]))
    assert.equal(snapshot.length, 102)
    edges.release()
})

test('signed link infos toggle and list like separate keys and orientations across the first rehash', () => {
    let state = 17
    /** Returns the next pseudo-random integer below `count`. */
    const pick = (count) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return Math.floor((state / 2 ** 32) * count)
    }
    const owner = {}
    for (let round = 0; round < 80; round++) {
        const edges = CavityEdges.acquire(owner)
        const reference = new IntegerDataMap()
        // Most rounds stay within the first bucket table; the others outgrow it.
        const range = round % 8 === 0 ? 4000 : 90
        for (let step = 0; step < 30 + (round % 8 === 0 ? 270 : 0); step++) {
            const key = 1 + pick(range) * (round % 3 === 0 ? 101 : 1)
            const positive = pick(2) === 0
            const present = reference.has(key)
            assert.equal(edges.has(key), present)
            assert.equal(edges.toggleInfo(positive ? key : -key), present)
            reference.set(key, positive)
            if (present) {
                reference.delete(key)
            }
            assert.equal(edges.has(key), !present)
        }
        const entries = reference.computedEntries()
        assert.deepEqual(edges.computedEntries(), entries)
        const infos = edges.computedInfos()
        if (infos) {
            assert.deepEqual(infos, entries.map(([key, positive]) => (positive ? key : -key)))
        }
        assert.equal(infos === null, range === 4000)
        edges.release()
        assert.equal(edges.has(1), false)
    }
})

test('the next element of a cavity is the first candidate that shares a link with the boundary', () => {
    let state = 5
    /**
     * Returns the next pseudo-random integer.
     * @param {number} count Number above all results.
     * @returns {number} Integer from 0.
     */
    const pick = (count) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return Math.floor((state / 2 ** 32) * count)
    }
    const elements = new CavityElements()
    const lengths = new Set()
    for (let round = 0; round < 400; round += 1) {
        const count = 2 + pick(60)
        // Few links make a damaged mesh, in which several elements use one link and an element can use a link twice.
        const linkCount = 3 + pick(round % 2 ? 40 : 240)
        const triangles = new ElementDomain()
        const infos = new Map()
        for (let id = 1; id <= count; id += 1) {
            infos.set(
                id,
                Array.from({ length: 3 }, () => (1 + pick(linkCount)) * (pick(2) ? 1 : -1))
            )
            triangles.append(id, ...infos.get(id))
        }
        const ids = [...infos.keys()].sort(() => pick(3) - 1).slice(0, 1 + pick(count))
        const seed = round % 3 ? ids[pick(ids.length)] : 1 + pick(count)
        const boundary = new CavityEdges()
        /**
         * Moves the links of an element to the other side of the boundary.
         * @param {number} id Deleted element.
         * @returns {void}
         */
        const remove = (id) => infos.get(id).forEach((info) => boundary.toggleInfo(info))
        // The whole list is read again after every deletion.
        const expected = [seed]
        remove(seed)
        for (let next = 0; next !== undefined;) {
            next = ids.find((id) => !expected.includes(id) && infos.get(id).some((info) => boundary.has(Math.abs(info))))
            if (next !== undefined) {
                expected.push(next)
                remove(next)
            }
        }
        const links = boundary.computedEntries()
        boundary.release()
        const actual = []
        elements.begin({ triangles, nextLinkId: linkCount + 1 }, seed, ids)
        for (let id = seed; id !== 0; id = elements.next(boundary)) {
            actual.push(id)
            remove(id)
        }
        assert.deepEqual(actual, expected, `Round ${round}`)
        assert.deepEqual(boundary.computedEntries(), links)
        boundary.release()
        lengths.add(actual.length)
    }
    assert.ok(lengths.size > 20, 'The cavities have different sizes')
})
