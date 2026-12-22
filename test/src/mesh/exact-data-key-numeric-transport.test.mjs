import assert from 'node:assert/strict'
import test from 'node:test'
import { createExactDataKey, createExactDataTupleKey } from '../../../src/runtime/exact-data-key.mjs'

/** Reads a binary64 value without rounding its significand or changing its exponent. */
function fromBits(bits) {
    const storage = new DataView(new ArrayBuffer(8))
    storage.setBigUint64(0, bits)
    return storage.getFloat64(0)
}

test('exact keys distinguish adjacent binary64 values across exponents and signed zero', () => {
    const values = [0, -0, Number.MIN_VALUE, -Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE, NaN, Infinity, -Infinity]
    for (const exponent of [1n, 9n, 511n, 1022n, 1023n, 1024n, 2045n]) {
        for (const significand of [1n, 2n, 7n, 0xfffffn, 0xffffffffffffen]) {
            const bits = (exponent << 52n) | significand
            values.push(fromBits(bits), fromBits(bits | (1n << 63n)))
        }
    }
    const keys = values.map((value) => createExactDataKey(value))
    assert.equal(new Set(keys).size, values.length)
    for (const value of values) assert.equal(createExactDataTupleKey(value), createExactDataKey([value]))
})

test('all NaN payloads retain the same exact scalar equivalence', () => {
    const expected = createExactDataKey(NaN)
    for (const bits of [0x7ff0000000000001n, 0x7ff8000000000001n, 0x7fffffffffffffffn, 0xfff80000000000ffn]) {
        const value = fromBits(bits)
        assert.ok(Number.isNaN(value))
        assert.equal(createExactDataKey(value), expected)
    }
})

test('structural boundaries cannot collide with tag-like strings or nested layouts', () => {
    const values = [
        undefined,
        null,
        true,
        false,
        '',
        'u',
        'l',
        't',
        'f',
        'a0:p0:',
        'n\u0000\u0000\u0000\u0000',
        [],
        [[]],
        [undefined],
        ['u'],
        { u: undefined },
        { a: [] },
        { 'a0:p0:': 's1:x' },
        ['a', 'b'],
        ['ab'],
        { a: 'bc' },
        { ab: 'c' }
    ]
    assert.equal(new Set(values.map(createExactDataKey)).size, values.length)
})

test('numeric words and unpaired UTF-16 values survive worker and JSON transport exactly', () => {
    const values = [fromBits(0x3ff0d800dc003a5bn), fromBits(0xbff0ffff00003a5dn), -0, '\ud800\u0000:\udfff', { '\udc00:': '\ud800' }]
    const key = createExactDataKey(values)
    assert.equal(createExactDataKey(structuredClone(values)), key)
    assert.equal(structuredClone(key), key)
    assert.equal(JSON.parse(JSON.stringify(key)), key)
})

test('noncanonical and hidden array properties remain distinct exact inputs', () => {
    const keys = [createExactDataKey([0, -0])]
    for (const name of ['00', '-0', '01', '1e0', '1.0', '4294967295', '__proto__', 'p0:']) {
        for (const value of [undefined, -0]) {
            const array = [0, -0]
            Object.defineProperty(array, name, { value })
            keys.push(createExactDataKey(array))
        }
    }
    assert.equal(new Set(keys).size, keys.length)
})
