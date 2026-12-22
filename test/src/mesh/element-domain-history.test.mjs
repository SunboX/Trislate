import assert from 'node:assert/strict'
import test from 'node:test'
import { ElementDomain } from '../../../src/mesh/sampler/bspline/polygons/element-domain.mjs'
import { PackedKeys } from '../../../src/mesh/sampler/bspline/polygons/packed-keys.mjs'
import { PackedMap } from '../../../src/mesh/sampler/bspline/polygons/packed-map.mjs'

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
 * Builds deterministic signed links for an element ID.
 * @param {number} id Element ID.
 * @returns {number[]} Signed first, second and third link.
 */
function linksOf(id) {
    return [id + 1, -(id + 2), (id % 5) + 1]
}

/**
 * Builds the record a published domain stores for `linksOf(id)`.
 * @param {number} id Element ID.
 * @returns {{id: number, edgeIds: number[], edgeOrientations: boolean[]}} Triangle record.
 */
function recordOf(id) {
    return { id, edgeIds: [id + 1, id + 2, (id % 5) + 1], edgeOrientations: [true, false, true] }
}

/**
 * Collects keys in reference iteration order.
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
 * Collects the keys of a keys-only packed set in reference order.
 * @param {PackedKeys} keys Key set.
 * @returns {number[]} Keys in visit order.
 */
function packedKeys(keys) {
    const result = []
    keys.forEach((key) => {
        result.push(key)
    })
    return result
}

/**
 * Collects forEachId IDs and checks that every visit still exposes its page.
 * @param {ElementDomain} domain Domain without handed-out records.
 * @returns {number[]} IDs in visit order.
 */
function pageIds(domain) {
    const ids = []
    domain.forEachId((id, page, offset) => {
        assert.notEqual(page, null)
        assert.deepEqual(Array.from(page.subarray(offset, offset + 3)), linksOf(id))
        ids.push(id)
    })
    return ids
}

/**
 * Appends consecutive IDs and deletes random live ones in both a domain and an always-general reference.
 * @param {function(): number} next Random source.
 * @param {number} count Number of appended IDs.
 * @param {number} deleteRatio Probability-like ratio, in 1/16 units, of deleting a random live ID after an append.
 * @returns {{domain: ElementDomain, reference: PackedMap, live: number[]}} Both representations and the live IDs.
 */
function churn(next, count, deleteRatio) {
    const domain = new ElementDomain()
    const reference = new PackedMap()
    const live = []
    for (let id = 1; id <= count; id++) {
        domain.append(id, ...linksOf(id))
        reference.set(id, recordOf(id))
        live.push(id)
        while (live.length > 0 && next() % 16 < deleteRatio) {
            const [removed] = live.splice(next() % live.length, 1)
            assert.equal(domain.delete(removed), true)
            assert.equal(reference.delete(removed), true)
        }
    }
    return { domain, reference, live }
}

test('packed key sets preserve traversal order across resizes, emptied blocks and reinsertions', () => {
    for (const [seed, span] of [
        [1, 5000],
        [2, 40000],
        [3, 200000],
        [4, 120]
    ]) {
        const next = generator(seed)
        const keys = new PackedKeys()
        const reference = new PackedMap()
        const members = new Set()
        for (let step = 0; step < 30000; step++) {
            const key = next() % span
            if (next() % 3 === 0 && members.size > 0) {
                assert.equal(keys.delete(key), reference.delete(key))
                members.delete(key)
            } else {
                keys.add(key)
                reference.set(key, true)
                members.add(key)
            }
            if (step % 997 === 0) {
                assert.deepEqual(packedKeys(keys), computedKeys(reference))
            }
        }
        assert.equal(keys.size, reference.size)
        assert.deepEqual(packedKeys(keys), computedKeys(reference))
        // A general map adopting the copied chains continues the same history.
        const { bucketCount, chains } = keys.chains()
        const adopted = PackedMap.fromChains(bucketCount, chains, [...reference])
        if (reference.bucketCount > 101) {
            assert.equal(adopted.bucketCount, reference.bucketCount)
        }
        for (let step = 0; step < 5000; step++) {
            const key = next() % (span * 2)
            if (step % 2 === 0) {
                adopted.set(key, true)
                reference.set(key, true)
            } else {
                assert.equal(adopted.delete(key), reference.delete(key))
            }
        }
        assert.deepEqual(computedKeys(adopted), computedKeys(reference))
        assert.deepEqual([...adopted.keys()], [...reference.keys()])
    }
})

test('element domains keep their pages past the first buckets with the published bucket history', () => {
    for (const [seed, count, deleteRatio] of [
        [11, 3300, 0],
        [12, 12000, 7],
        [13, 60000, 4],
        [14, 9000, 15],
        [15, 40000, 1]
    ]) {
        const next = generator(seed)
        const { domain, reference, live } = churn(next, count, deleteRatio)
        assert.equal(domain.published, false)
        assert.equal(domain.size, reference.size)
        assert.deepEqual(pageIds(domain), computedKeys(reference))
        // JavaScript Map order: the reference received ascending IDs only.
        assert.deepEqual([...domain.keys()], [...reference.keys()])
        assert.deepEqual(
            [...live].sort((first, second) => first - second),
            [...reference.keys()]
        )
        const rebuilt = []
        domain.forEachRebuiltId((id) => {
            rebuilt.push(id)
        })
        assert.deepEqual(rebuilt, computedKeys(new PackedMap(reference)))

        // A copy equals a clone of the published map, including its later rehash history.
        const copy = domain.copyToPackedMap((triangle) => ({ ...triangle }))
        const referenceCopy = reference.clone((triangle) => ({ ...triangle }))
        assert.equal(copy.bucketCount, referenceCopy.bucketCount)
        assert.deepEqual([...copy], [...referenceCopy])
        for (let id = count + 1; id <= count + 4000; id++) {
            copy.set(id, recordOf(id))
            referenceCopy.set(id, recordOf(id))
            const removed = next() % id
            assert.equal(copy.delete(removed), referenceCopy.delete(removed))
        }
        assert.deepEqual(computedKeys(copy), computedKeys(referenceCopy))
        assert.equal(domain.published, false)
        assert.deepEqual(pageIds(domain), computedKeys(reference))

        // Publication adopts the same chains and Map order, and the domain then forwards to it.
        const published = domain.publish()
        assert.equal(published.bucketCount, reference.bucketCount)
        assert.deepEqual([...published], [...reference])
        for (let id = count + 1; id <= count + 4000; id++) {
            domain.append(id, ...linksOf(id))
            reference.set(id, recordOf(id))
            const removed = next() % id
            assert.equal(domain.delete(removed), reference.delete(removed))
        }
        assert.deepEqual(computedKeys(domain), computedKeys(reference))
        assert.deepEqual([...domain.keys()], [...reference.keys()])
    }
})

test('element domain Map iteration matches Map.forEach when the visitor removes or appends elements', () => {
    const next = generator(21)
    const { domain, reference } = churn(next, 5000, 5)
    const visitedDomain = []
    const visitedReference = []
    let appendedId = 5001
    /**
     * Removes a later element and occasionally appends the next ID, identically for both representations.
     * @param {Map<number, object>|ElementDomain} target Representation being visited.
     * @param {number[]} visited Visit log of that representation.
     * @param {number} id Visited ID.
     * @param {number} step Visit index shared by both walks.
     * @returns {void}
     */
    function mutate(target, visited, id, step) {
        visited.push(id)
        target.delete(id + 3)
        if (step % 50 === 0) {
            if (target === domain) {
                domain.append(appendedId, ...linksOf(appendedId))
            } else {
                reference.set(appendedId, recordOf(appendedId))
            }
        }
    }
    let step = 0
    domain.forEach((triangle, id, owner) => {
        assert.equal(owner, domain)
        assert.deepEqual(triangle, recordOf(id))
        mutate(domain, visitedDomain, id, step)
        if (step % 50 === 0) {
            appendedId += 1
        }
        step += 1
    })
    appendedId = 5001
    step = 0
    reference.forEach((triangle, id) => {
        mutate(reference, visitedReference, id, step)
        if (step % 50 === 0) {
            appendedId += 1
        }
        step += 1
    })
    assert.deepEqual(visitedDomain, visitedReference)
    assert.deepEqual(computedKeys(domain), computedKeys(reference))
})
