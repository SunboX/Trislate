import { PcurveCopyFactory } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-copy-factory.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { PcurveRetentionCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve-retention.mjs'

test('retained pcurves evict by storage and preserve recently used independent copies', () => {
    const cache = new PcurveRetentionCache(100)
    const first = PcurveCopyFactory.create({ origin: [-0, 1] })
    const second = PcurveCopyFactory.create({ origin: [2, 3] })
    cache.set('first', first, 40)
    cache.set('second', second, 40)
    cache.get('first')().origin.fill(123)
    cache.set('third', second, 40)
    assert.equal(cache.get('second'), undefined)
    assert.deepEqual(cache.get('first')(), { origin: [-0, 1] })
    assert.deepEqual(cache.get('third')(), { origin: [2, 3] })
    cache.set('oversized', second, 101)
    assert.equal(cache.get('oversized'), undefined)
    assert.deepEqual(cache.get('first')(), { origin: [-0, 1] })
    cache.set('first', first, 70)
    assert.equal(cache.get('third'), undefined)
    assert.equal(cache.get('first'), first)
})

test('copy storage includes hidden arrays of working coordinates and grows with the retained coefficients', () => {
    const small = { bytes: 0 }
    const large = { bytes: 0 }
    const source = { origin: [-0, 1] }
    const first = PcurveCopyFactory.create(source, small)
    Object.defineProperty(source, 'workingUnitPcurve', { value: { controlPoints: Array.from({ length: 100 }, () => [1, 2]) } })
    const second = PcurveCopyFactory.create(source, large)
    assert.ok(small.bytes > 0)
    assert.ok(large.bytes > small.bytes + 100 * 2 * 8)
    assert.deepEqual(first(), { origin: [-0, 1] })
    assert.deepEqual(second(), source)
    assert.notEqual(second().workingUnitPcurve.controlPoints, source.workingUnitPcurve.controlPoints)
})

test('linked recency preserves Map-order eviction across replacement, promotion and oversized writes', () => {
    // Independent reference retains the original observable byte-budget contract.
    const reference = new Map()
    const limit = 91
    let retainedBytes = 0
    const cache = new PcurveRetentionCache(limit)
    const keys = ['a', 'b', 'c', 'd', 'e', -0, NaN, {}, Symbol('scratch')]
    let random = 8129
    /** Produces repeatable operations without coupling expected order to the linked implementation. */
    function next() {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0
        return random
    }
    for (let operation = 0; operation < 3000; operation += 1) {
        const key = keys[next() % keys.length]
        if (next() % 3 === 0) {
            const expected = reference.get(key)
            if (expected) {
                reference.delete(key)
                reference.set(key, expected)
            }
            assert.equal(cache.get(key), expected?.value, `cache read ${operation}`)
        } else {
            const value = { operation }
            const bytes = next() % 125
            if (bytes <= limit) {
                const previous = reference.get(key)
                if (previous) {
                    retainedBytes -= previous.bytes
                    reference.delete(key)
                }
                while (retainedBytes + bytes > limit && reference.size) {
                    const oldest = reference.keys().next().value
                    retainedBytes -= reference.get(oldest).bytes
                    reference.delete(oldest)
                }
                reference.set(key, { value, bytes })
                retainedBytes += bytes
            }
            cache.set(key, value, bytes)
        }
        // Reading every key also checks the retained values and promotion order
        // before the next insertion exercises eviction after that promotion.
        if (operation % 47 === 0)
            for (const candidate of keys) {
                const expected = reference.get(candidate)
                if (expected) {
                    reference.delete(candidate)
                    reference.set(candidate, expected)
                }
                assert.equal(cache.get(candidate), expected?.value)
            }
    }
})

test('eviction and replacement dispose associated lookup state exactly once', () => {
    const cache = new PcurveRetentionCache(10)
    const events = []
    assert.equal(cache.set('first', 1, 5, () => events.push('first')), true)
    assert.equal(cache.set('second', 2, 5, () => events.push('second')), true)
    assert.equal(cache.set('first', 3, 5, () => events.push('replacement')), true)
    assert.deepEqual(events, ['first'])
    assert.equal(cache.set('large', 4, 11, () => events.push('oversized')), false)
    assert.equal(cache.get('first'), 3)
    assert.equal(cache.set('third', 5, 5, () => events.push('third')), true)
    assert.deepEqual(events, ['first', 'second'])
    assert.equal(cache.set('fourth', 6, 5), true)
    assert.deepEqual(events, ['first', 'second', 'replacement'])
    assert.equal(cache.get('first'), undefined)
})
