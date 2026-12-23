import { LazyWeakTable } from '../../../src/brep/intersections/curve-intersections.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Creates a deterministic generator of doubles in [0, 1).
 * @param {number} seed Unsigned 32-bit start state.
 * @returns {() => number} Mulberry32 generator.
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let value = state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}

test('an untouched table answers undefined for every kind of key', () => {
    const table = new LazyWeakTable()
    for (const key of [{}, [], () => {}, null, undefined, 0, NaN, 'text', Symbol.iterator]) {
        assert.equal(table.get(key), new WeakMap().get(key))
        assert.equal(table.get(key), undefined)
    }
})

test('random reads and writes match a WeakMap', () => {
    const random = createRandom(0x1f2e3d4c)
    const keys = Array.from({ length: 24 }, (_, index) => (index % 3 === 0 ? [index] : { index }))
    for (let round = 0; round < 40; round += 1) {
        const table = new LazyWeakTable()
        const reference = new WeakMap()
        for (let step = 0; step < 200; step += 1) {
            const key = keys[Math.floor(random() * keys.length)]
            if (random() < 0.4) {
                // Stored values include undefined, repeated values and the key itself.
                const value = [undefined, null, 0, step, key, [step, step]][Math.floor(random() * 6)]
                assert.equal(table.set(key, value), undefined)
                reference.set(key, value)
            }
            assert.equal(table.get(key), reference.get(key))
        }
        for (const key of keys) {
            assert.equal(table.get(key), reference.get(key))
        }
    }
})

test('tables are independent and keep the last value written for a key', () => {
    const first = new LazyWeakTable()
    const second = new LazyWeakTable()
    const key = [1, 2]
    const equalContent = [1, 2]
    first.set(key, 'a')
    first.set(key, 'b')
    assert.equal(first.get(key), 'b')
    assert.equal(first.get(equalContent), undefined)
    assert.equal(second.get(key), undefined)
    second.set(key, first)
    assert.equal(second.get(key), first)
    assert.equal(first.get(key), 'b')
})

test('keys that cannot be held weakly are rejected like WeakMap.set', () => {
    for (const key of [null, undefined, 1, 'text', true]) {
        const table = new LazyWeakTable()
        assert.throws(() => new WeakMap().set(key, 1), TypeError)
        assert.throws(() => table.set(key, 1), TypeError)
        // A rejected write leaves the table usable.
        const valid = {}
        table.set(valid, 2)
        assert.equal(table.get(valid), 2)
        assert.equal(table.get(key), undefined)
    }
})
