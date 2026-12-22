import assert from 'node:assert/strict'
import test from 'node:test'
import { IndexedLinkMap } from '../../../src/mesh/sampler/bspline/polygons/indexed-link-map.mjs'
import { PackedKeys } from '../../../src/mesh/sampler/bspline/polygons/packed-keys.mjs'
import { PackedMap } from '../../../src/mesh/sampler/bspline/polygons/packed-map.mjs'

/** @typedef {{id: number, firstNode: number, lastNode: number, frontier: boolean, triangleIds: number[], deleted?: boolean}} Link */

/**
 * Produces a repeatable pseudo-random sequence.
 * @param {number} seed Initial state.
 * @returns {(count: number) => number} Generator of integers in [0, count).
 */
function integerSource(seed) {
    let state = seed >>> 0
    return (count) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return Math.floor((state / 2 ** 32) * count)
    }
}

/** Keeps indexed links in an ordinary packed map and a separate slot table, the direct form of both reference containers. */
class ReferenceLinks {
    live = new PackedMap()
    /** @type {Map<number, Link>} */
    slots = new Map()

    /**
     * Registers or substitutes a link.
     * @param {number} id Link ID.
     * @param {Link} link Record.
     * @returns {void}
     */
    set(id, link) {
        link.deleted = false
        this.slots.set(id, link)
        this.live.set(id, link)
    }

    /**
     * Removes a link from the live domain, keeping its slot.
     * @param {number} id Link ID.
     * @returns {boolean} Whether the link was live.
     */
    delete(id) {
        const link = this.live.get(id)
        if (!link) {
            return false
        }
        link.deleted = true
        link.frontier = false
        return this.live.delete(id)
    }
}

/**
 * Creates one link record.
 * @param {number} id Link ID.
 * @param {number} node First node; the link ends at the next one.
 * @returns {Link} New record.
 */
function createLink(id, node) {
    return { id, firstNode: node, lastNode: node + 1, frontier: node % 3 === 0, triangleIds: [] }
}

/**
 * Collects the reference traversal of a packed link storage.
 * @param {{forEachInBucketOrder: (visit: (link: Link, id: number) => void) => void}} links Storage.
 * @returns {Array<[number, number]>} Link IDs with their first nodes.
 */
function referenceOrder(links) {
    const order = []
    links.forEachInBucketOrder((link, id) => order.push([id, link.firstNode]))
    return order
}

/**
 * Compares the observable content of an indexed storage with its reference.
 * @param {IndexedLinkMap} actual Storage under test.
 * @param {ReferenceLinks} expected Reference in the same state.
 * @returns {void}
 */
function assertSameLinks(actual, expected) {
    assert.equal(actual.size, expected.live.size)
    assert.equal(actual.bucketCount, expected.live.bucketCount)
    assert.deepEqual([...actual], [...expected.live])
    assert.deepEqual([...actual.keys()], [...expected.live.keys()])
    assert.deepEqual([...actual.values()], [...expected.live.values()])
    const visited = []
    actual.forEach((link, id, owner) => {
        assert.equal(owner, actual)
        visited.push([id, link])
    })
    assert.deepEqual(visited, [...expected.live])
    assert.deepEqual(referenceOrder(actual), referenceOrder(expected.live))
    const orders = [...actual.keys()].map((id) => actual.allocationOrder(id))
    assert.ok(orders.every((order, index) => order >= 0 && (index === 0 || order > orders[index - 1])))
    for (const [id, link] of expected.slots) {
        assert.deepEqual(actual.get(id), link)
        assert.equal(actual.has(id), expected.live.has(id))
    }
}

/**
 * Applies one random removal, reuse, substitution or new registration to both storages.
 * @param {IndexedLinkMap} actual Storage under test.
 * @param {ReferenceLinks} expected Reference storage.
 * @param {{queue: number[], next: number}} ids Removed IDs, oldest first, and the next unused ID. Both are updated.
 * @param {(count: number) => number} pick Integer source.
 * @returns {void}
 */
function mutate(actual, expected, ids, pick) {
    const action = pick(10)
    if (action < 4 && expected.live.size > 0) {
        const id = [...expected.live.keys()][pick(expected.live.size)]
        assert.equal(actual.delete(id), expected.delete(id))
        assert.equal(actual.delete(id), false)
        ids.queue.push(id)
    } else if (action === 4 && expected.live.size > 0) {
        const id = [...expected.live.keys()][pick(expected.live.size)]
        const node = pick(1000)
        actual.set(id, createLink(id, node))
        expected.set(id, createLink(id, node))
    } else {
        const id = ids.queue.length > 0 && action < 9 ? ids.queue.shift() : ids.next++
        const node = pick(1000)
        actual.set(id, createLink(id, node))
        expected.set(id, createLink(id, node))
    }
}

for (const start of [1, 90, 3200]) {
    test(`link registration, reference and slot order equal separate containers from ID ${start} onwards`, () => {
        const pick = integerSource(start)
        const actual = new IndexedLinkMap()
        const expected = new ReferenceLinks()
        const ids = { queue: [], next: start }
        for (let step = 0; step < 1500; step += 1) {
            mutate(actual, expected, ids, pick)
            if (step % 50 === 0) {
                assertSameLinks(actual, expected)
            }
        }
        assertSameLinks(actual, expected)
    })
}

test('walks over links see removals, reuse and registrations like walks over a Map', () => {
    for (let seed = 1; seed <= 30; seed += 1) {
        const pick = integerSource(seed)
        const actual = new IndexedLinkMap()
        const expected = new ReferenceLinks()
        const ids = { queue: [], next: 1 }
        for (let step = 0; step < 120; step += 1) {
            mutate(actual, expected, ids, pick)
        }
        const actualWalk = actual.entries()
        const expectedWalk = expected.live.entries()
        // More mutations per step than live links force the allocation log to be compacted below the walk.
        for (let step = 0; step < 60; step += 1) {
            assert.deepEqual(actualWalk.next(), expectedWalk.next())
            for (let count = pick(12); count > 0; count -= 1) {
                mutate(actual, expected, ids, pick)
            }
        }
        const actualVisits = []
        const expectedVisits = []
        const actualIds = { queue: ids.queue.slice(), next: ids.next }
        // Each callback removes a later link and re-registers the oldest removed ID at the end.
        const visitWith = (links, visits, queue) => (link, id) => {
            visits.push([id, link.firstNode])
            const last = [...links.keys()].at(-1)
            if (visits.length < 40 && last !== id) {
                links.delete(last)
                queue.push(last)
                const reused = queue.shift()
                links.set(reused, createLink(reused, visits.length))
            }
        }
        actual.forEach(visitWith(actual, actualVisits, actualIds.queue))
        expected.live.forEach(visitWith(expected.live, expectedVisits, ids.queue))
        assert.deepEqual(actualVisits, expectedVisits)
    }
})

test('a cleared storage restarts a running walk and keeps its reference bucket count', () => {
    const links = new IndexedLinkMap([1, 2, 3].map((id) => [id, createLink(id, id)]))
    const reference = new PackedMap([1, 2, 3].map((id) => [id, createLink(id, id)]))
    const walks = [links.keys(), reference.keys()]
    assert.deepEqual(walks[0].next(), walks[1].next())
    for (const storage of [links, reference]) {
        storage.clear()
        storage.set(7, createLink(7, 7))
        storage.set(2, createLink(2, 2))
    }
    assert.deepEqual([...walks[0]], [...walks[1]])
    assert.equal(links.bucketCount, reference.bucketCount)
    assert.deepEqual([...links.keys()], [7, 2])
    assert.deepEqual([...links.keys()], [...reference.keys()])
    assert.equal(links.get(1), undefined)
})

test('a cloned storage diverges from its source in slots, registrations and buckets', () => {
    const pick = integerSource(77)
    const source = new IndexedLinkMap()
    const reference = new ReferenceLinks()
    const ids = { queue: [], next: 3000 }
    for (let step = 0; step < 900; step += 1) {
        mutate(source, reference, ids, pick)
    }
    const branch = source.clone((link) => ({ ...link, triangleIds: link.triangleIds.slice() }))
    assertSameLinks(branch, reference)
    const branchIds = { queue: ids.queue.slice(), next: ids.next }
    const before = [...source].map(([id, link]) => [id, { ...link }])
    const branchReference = new ReferenceLinks()
    branchReference.live = reference.live.clone((link) => ({ ...link }))
    for (const [id, link] of reference.slots) {
        branchReference.slots.set(id, branchReference.live.get(id) ?? { ...link })
    }
    for (let step = 0; step < 900; step += 1) {
        mutate(branch, branchReference, branchIds, pick)
    }
    assertSameLinks(branch, branchReference)
    assert.deepEqual([...source], before)
    assertSameLinks(source, reference)
})

test('inactive links cannot be substituted, and a substitution keeps the registration position', () => {
    const links = new IndexedLinkMap([4, 9].map((id) => [id, createLink(id, id)]))
    const order = links.allocationOrder(4)
    const remapped = createLink(4, 30)
    links.substitute(4, remapped)
    assert.equal(links.get(4), remapped)
    assert.equal(links.allocationOrder(4), order)
    links.delete(9)
    assert.equal(links.allocationOrder(9), -1)
    assert.throws(() => links.substitute(9, remapped), /inactive/)
    assert.throws(() => links.substitute(5, remapped), /inactive/)
})

test('a cloned packed key set grows independently in reference order', () => {
    const source = new PackedKeys()
    const reference = new PackedMap()
    for (let key = 5; key < 9000; key += 37) {
        source.add(key)
        reference.set(key, key)
    }
    const branch = source.clone()
    const branchReference = reference.clone()
    for (let key = 5; key < 9000; key += 74) {
        assert.equal(branch.delete(key), branchReference.delete(key))
    }
    for (let key = 20000; key < 40000; key += 33) {
        branch.add(key)
        branchReference.set(key, key)
    }
    /**
     * Collects the keys of a set in reference order.
     * @param {PackedKeys} keys Key set.
     * @returns {number[]} Keys.
     */
    const collect = (keys) => {
        const result = []
        keys.forEach((key) => result.push(key))
        return result
    }
    const collectReference = (map) => {
        const result = []
        map.forEachInBucketOrder((value, key) => result.push(key))
        return result
    }
    assert.deepEqual(collect(branch), collectReference(branchReference))
    assert.equal(branch.bucketCount, branchReference.bucketCount)
    assert.deepEqual(collect(source), collectReference(reference))
    assert.equal(source.bucketCount, reference.bucketCount)
})
