import assert from 'node:assert/strict'
import test from 'node:test'
import { ElementDomain } from '../../../src/mesh/sampler/bspline/polygons/element-domain.mjs'
import { IntegerDataMap } from '../../../src/mesh/sampler/bspline/polygons/cavity-edge-workspace.mjs'
import { PackedMap } from '../../../src/mesh/sampler/bspline/polygons/packed-tables.mjs'

/**
 * Builds deterministic signed links for an element ID; every link is a nonzero 32-bit integer.
 * @param {number} id Element ID.
 * @returns {number[]} Signed first, second and third link.
 */
function linksOf(id) {
    return [id + 1, -(id + 2), (id % 5) + 1]
}

/**
 * Applies the same operation script to a compact element domain and to an ordinary packed map.
 * @param {Array<[string, number]>} operations `append`, `delete` or `get` with the element ID.
 * @returns {{domain: ElementDomain, reference: PackedMap, materialized: Set<number>}} Both representations and IDs read through `get`.
 */
function build(operations) {
    const domain = new ElementDomain()
    const reference = new PackedMap()
    const materialized = new Set()
    for (const [operation, id] of operations) {
        if (operation === 'append') {
            const [first, second, third] = linksOf(id)
            domain.append(id, first, second, third)
            reference.set(id, { id, edgeIds: [Math.abs(first), Math.abs(second), Math.abs(third)], edgeOrientations: [true, false, true] })
        } else if (operation === 'delete') {
            assert.equal(domain.delete(id), reference.delete(id))
            materialized.delete(id)
        } else {
            domain.get(id)
            materialized.add(id)
        }
    }
    return { domain, reference, materialized }
}

/**
 * Collects packed-map keys in reference iteration order.
 * @param {{forEachInBucketOrder: function(function(unknown, number): void): void}} map Packed map or element domain.
 * @returns {number[]} Keys in visit order.
 */
function computedKeys(map) {
    const keys = []
    map.forEachInBucketOrder((unusedValue, key) => {
        keys.push(key)
    })
    return keys
}

/**
 * Collects every forEachId visit.
 * @param {ElementDomain} domain Domain to observe.
 * @returns {Array<[number, Int32Array|null, number]>} ID, page and offset per visit.
 */
function idVisits(domain) {
    const visits = []
    domain.forEachId((id, page, offset) => {
        visits.push([id, page, offset])
    })
    return visits
}

/**
 * Creates `append` operations for a consecutive ID range.
 * @param {number} from First ID.
 * @param {number} to Last ID, inclusive.
 * @returns {Array<[string, number]>} Operations.
 */
function appendRange(from, to) {
    const operations = []
    for (let id = from; id <= to; id++) {
        operations.push(['append', id])
    }
    return operations
}

/**
 * Checks forEachId against the ordinary packed map and the domain's own record traversal.
 * @param {Array<[string, number]>} operations Operation script.
 * @param {'pages'|'records'|'mixed'} expectation Whether every visit must expose a page, none may, or either is allowed.
 * @returns {void}
 */
function assertReferenceIdOrder(operations, expectation) {
    const { domain, reference, materialized } = build(operations)
    const visits = idVisits(domain)
    const ids = visits.map(([id]) => id)
    assert.deepEqual(ids, computedKeys(reference))
    assert.equal(new Set(ids).size, ids.length)
    assert.equal(ids.length, domain.size)
    for (const [id, page, offset] of visits) {
        if (expectation === 'pages') {
            assert.notEqual(page, null, `id ${id} should expose its signed-link page`)
        } else if (expectation === 'records') {
            assert.equal(page, null)
            assert.equal(offset, 0)
        }
        if (page !== null) {
            assert.equal(materialized.has(id), false)
            assert.equal(page, domain.page(id))
            assert.equal(offset, (id & 63) * 3)
            assert.deepEqual(Array.from(page.subarray(offset, offset + 3)), linksOf(id))
        } else {
            assert.equal(domain.page(id), null)
        }
    }
    // Visiting IDs must not materialize records: a second walk sees the same pages.
    assert.deepEqual(idVisits(domain), visits)
    // The record traversal (which materializes) and the published map agree on the order.
    assert.deepEqual(computedKeys(domain), ids)
    const published = domain.publish()
    assert.deepEqual(computedKeys(published), ids)
    const publishedVisits = idVisits(domain)
    const publishedIds = publishedVisits.map(([id]) => id)
    assert.deepEqual(publishedIds, ids)
    assert.ok(publishedVisits.every(([, page, offset]) => page === null && offset === 0))
}

test('forEachId walks sequential compact domains in packed-map order below and across the first-bucket limit', () => {
    for (const last of [1, 31, 32, 33, 64, 65, 200, 3231]) {
        assertReferenceIdOrder(appendRange(1, last), 'pages')
    }
    // ID 3232 no longer fits the 101 first buckets of 32 IDs. The pages stay private while the
    // domain continues the general map's bucket history.
    assertReferenceIdOrder(appendRange(1, 3240), 'pages')
    assertReferenceIdOrder([], 'pages')
})

test('forEachId skips removed IDs, empty blocks and materialized records without reordering', () => {
    const holes = appendRange(1, 300)
    for (let id = 1; id <= 300; id++) {
        if (id % 3 === 0 || id % 7 === 0 || (id >= 33 && id <= 64)) {
            holes.push(['delete', id])
        }
    }
    assertReferenceIdOrder(holes, 'pages')
    const interleaved = []
    for (let id = 1; id <= 500; id++) {
        interleaved.push(['append', id])
        if (id % 4 === 0) {
            interleaved.push(['delete', id - 2])
        }
        if (id % 11 === 0) {
            interleaved.push(['get', id - 1])
        }
    }
    assertReferenceIdOrder(interleaved, 'mixed')
    // Deleting every live ID leaves an allocated but empty domain.
    const emptied = appendRange(1, 40)
    for (let id = 40; id >= 1; id--) {
        emptied.push(['delete', id])
    }
    assertReferenceIdOrder(emptied, 'pages')
})

test('forEachId follows the general map after deleted IDs are re-used', () => {
    for (const last of [10, 33, 129, 3231]) {
        const reused = appendRange(1, last)
        reused.push(['delete', 2], ['delete', last - 1], ['append', 2], ['append', last + 1], ['append', last - 1])
        assertReferenceIdOrder(reused, 'records')
    }
})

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
 * Independent integer hash map with chained buckets, front insertion and upward resizing.
 * @param {Array<[string, number]>} operations `set` or `delete` with the key.
 * @returns {number[]} Keys in ascending bucket order and newest-first chain order.
 */
function referenceDataMapKeys(operations) {
    const primes = [101, 1009, 2003, 5003, 10007, 20011]
    let bucketCount = 10
    let chains = new Map()
    let size = 0
    /**
     * Lists keys in iterator order.
     * @returns {number[]} Keys.
     */
    const keys = () => [...chains.keys()].sort((left, right) => left - right).flatMap((bucket) => chains.get(bucket))
    for (const [operation, key] of operations) {
        if (operation === 'delete') {
            const chain = chains.get(key % bucketCount) ?? []
            if (chain.includes(key)) {
                chain.splice(chain.indexOf(key), 1)
                size--
            }
            continue
        }
        if (size === 0 || size > bucketCount) {
            const next = primes.find((prime) => prime > size)
            if (next > bucketCount) {
                const rehashed = new Map()
                for (const old of keys()) {
                    const target = old % next
                    rehashed.set(target, [old, ...(rehashed.get(target) ?? [])])
                }
                chains = rehashed
                bucketCount = next
            }
        }
        const target = key % bucketCount
        if (!(chains.get(target)?.includes(key) ?? false)) {
            chains.set(target, [key, ...(chains.get(target) ?? [])])
            size++
        }
    }
    return keys()
}

/**
 * Builds random integer bind/unbind scripts with negative keys, bucket collisions and repeated keys.
 * @param {number} seed Generator seed.
 * @param {number} count Number of operations.
 * @param {number} span Key magnitude bound.
 * @returns {Array<[string, number]>} Operations.
 */
function randomScript(seed, count, span) {
    const next = generator(seed)
    const operations = []
    const recent = []
    for (let index = 0; index < count; index++) {
        const roll = next() % 10
        if (roll < 2 && recent.length > 0) {
            operations.push([roll === 0 ? 'delete' : 'set', recent[next() % recent.length]])
            continue
        }
        // Same-bucket neighbours: offset an earlier key by a multiple of 101.
        const base = roll === 2 && recent.length > 0 ? recent[recent.length - 1] + 101 * ((next() % 5) - 2) : (next() % (2 * span)) - span
        operations.push(['set', base])
        recent.push(base)
    }
    return operations
}

/**
 * Parses a comma-separated script such as `set 3, delete 3`; `-0` stays negative zero.
 * @param {string} text Operations separated by commas.
 * @returns {Array<[string, number]>} Operations.
 */
function parseScript(text) {
    return text.split(', ').map((step) => {
        const [operation, key] = step.split(' ')
        return [operation, Number(key)]
    })
}

test('integer data-map reference keys equal a stable bucket sort for small maps and the chain model for large ones', () => {
    const scripts = [
        parseScript('set 5, set 106, set -96, set 5, set 207, set 0, set -0, set -101, set 1'),
        parseScript('set 3, set 104, delete 3, set 3, set 205, delete 205, set -98, set 205'),
        Array.from({ length: 101 }, (unused, index) => ['set', ((index * 37) % 101) * 101 - 5000])
    ]
    for (let seed = 1; seed <= 12; seed++) {
        scripts.push(randomScript(seed, 20 + seed * 7, 400))
        scripts.push(randomScript(seed * 977, 600 + seed * 150, 50000))
    }
    let smallCount = 0
    let largeCount = 0
    for (const script of scripts) {
        const map = new IntegerDataMap()
        for (const [operation, key] of script) {
            if (operation === 'delete') {
                map.delete(key)
            } else {
                map.set(key, true)
            }
        }
        const expected = referenceDataMapKeys(script)
        const actual = map.computedKeys()
        assert.deepEqual(actual, expected)
        assert.equal(actual.length, map.size)
        const entryKeys = map.computedEntries().map(([key]) => key)
        assert.deepEqual(entryKeys, actual)
        if (map.bucketCount === 101 && map.size <= 101) {
            // The unrehashed path must equal the plain stable sort of reversed insertion order.
            const sorted = [...map.keys()].reverse().sort((left, right) => (left % map.bucketCount) - (right % map.bucketCount))
            assert.deepEqual(actual, sorted)
            smallCount++
        } else {
            largeCount++
        }
    }
    assert.ok(smallCount >= 12, `small maps exercised: ${smallCount}`)
    assert.ok(largeCount >= 12, `large maps exercised: ${largeCount}`)
})

test('a domain beyond the initial bucket count reports rehashes and can rebuild from scratch', () => {
    const operations = []
    for (let id = 1; id <= 3300; id += 1) {
        operations.push(['append', id])
    }
    const { domain: compact } = build(operations.slice(0, 64))
    assert.equal(compact.hasRehashHistory, false)
    const { domain } = build(operations)
    // Reaching 101 * 32 consecutive IDs starts the general map's bucket history, which can differ from a fresh rebuild.
    assert.equal(domain.hasRehashHistory, true)
    assert.equal(domain.published, false)
    for (let id = 1600; id < 3200; id += 1) {
        domain.delete(id)
    }
    const walked = []
    domain.forEachId((id) => {
        walked.push(id)
    })
    const replayed = []
    domain.forEachRebuiltId((id, page) => {
        assert.notEqual(page, null)
        replayed.push(id)
    })
    const rebuilt = []
    new PackedMap(domain.publish()).forEachInBucketOrder((unusedTriangle, id) => {
        rebuilt.push(id)
    })
    assert.deepEqual([...walked].sort((first, second) => first - second), [...rebuilt].sort((first, second) => first - second))
    assert.notDeepEqual(walked, rebuilt)
    assert.deepEqual(replayed, rebuilt)
    assert.equal(domain.published, true)
})
