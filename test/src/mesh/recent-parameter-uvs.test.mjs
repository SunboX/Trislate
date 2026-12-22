import assert from 'node:assert/strict'
import test from 'node:test'
import { RecentParameterUvs } from '../../../src/brep/topology/wires/recent-parameter-uvs.mjs'

/**
 * Creates a deterministic pseudo-random generator.
 * @param {number} seed Unsigned 32-bit seed.
 * @returns {() => number} Generator of numbers in [0, 1).
 */
function mulberry32(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let value = state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * Returns the neighbouring binary64 value above a finite number.
 * @param {number} value Finite number.
 * @returns {number} Next representable number toward positive infinity.
 */
function nextUp(value) {
    const view = new DataView(new ArrayBuffer(8))
    view.setFloat64(0, value)
    const bits = view.getBigUint64(0)
    view.setBigUint64(0, value >= 0 ? bits + 1n : bits - 1n)
    return view.getFloat64(0)
}

test('recent parameter UVs answer like an independent ring of the latest eight insertions', () => {
    const random = mulberry32(0x51ac)
    const ring = new RecentParameterUvs()
    // Reference: insertion-ordered list of the retained [parameter, u, v] entries.
    const reference = []
    const pool = [0, 5e-324, 1, nextUp(1), -1, Number.MAX_VALUE, 2 ** 32, 2 ** 32 + 1, 0.1 + 0.2, 0.3]
    let hits = 0
    for (let round = 0; round < 20000; round += 1) {
        const choice = random()
        let parameter
        if (choice < 0.4) {
            parameter = pool[pool.length - 1 - Math.floor(random() * Math.min(pool.length, 12))]
        } else if (choice < 0.6) {
            parameter = nextUp(pool[Math.floor(random() * pool.length)])
        } else {
            parameter = Math.floor(random() * 4096) / 64
        }
        if (Object.is(parameter, -0) || !Number.isFinite(parameter)) {
            continue
        }
        pool.push(parameter)
        const entry = reference.find((candidate) => candidate[0] === parameter)
        const actual = ring.get(parameter)
        assert.deepEqual(actual, entry ? entry.slice(1) : null, `parameter ${parameter}`)
        if (entry) {
            hits += 1
            continue
        }
        const u = random() < 0.05 ? -0 : random() * 8 - 4
        const v = random() < 0.05 ? NaN : random() * 8 - 4
        ring.insert(parameter, u, v)
        reference.push([parameter, u, v])
        if (reference.length > 8) {
            reference.shift()
        }
    }
    assert.ok(hits > 1000, `hits ${hits}`)
})

test('recent parameter UVs return a new array for every hit and keep signed coordinates', () => {
    const ring = new RecentParameterUvs()
    assert.equal(ring.get(0), null)
    ring.insert(0.25, -0, 3)
    const first = ring.get(0.25)
    const second = ring.get(0.25)
    assert.notEqual(first, second)
    assert.ok(Object.is(first[0], -0))
    first[1] = 99
    assert.deepEqual(ring.get(0.25), [-0, 3])
    assert.equal(ring.get(nextUp(0.25)), null)
    assert.equal(ring.get(0), null)
    assert.equal(ring.get(NaN), null)
    for (let index = 1; index <= 8; index += 1) {
        ring.insert(index, index, -index)
    }
    assert.equal(ring.get(0.25), null)
    assert.deepEqual(ring.get(1), [1, -1])
    assert.deepEqual(ring.get(8), [8, -8])
})
