import assert from 'node:assert/strict'
import test from 'node:test'
import { createExactDataKey } from '../../../src/runtime/exact-data-key.mjs'

test('dense coordinate keys retain signed zero, exceptional scalars and nested array identity', () => {
    const values = [0, -0, 1, Number.MIN_VALUE, Number.MAX_VALUE, NaN, Infinity, -Infinity, undefined, null]
    const keys = values.map((value) => createExactDataKey([value]))
    assert.equal(new Set(keys).size, values.length)
    assert.equal(createExactDataKey([[0.13, -7.25, 3.1]]), createExactDataKey(structuredClone([[0.13, -7.25, 3.1]])))
    assert.notEqual(createExactDataKey([[1, 2, 3]]), createExactDataKey([1, 2, 3]))
    assert.notEqual(createExactDataKey(new Array(3)), createExactDataKey([undefined, undefined, undefined]))
})

test('dense-array optimization retains hidden and noncanonical properties and rejects unsafe hooks', () => {
    const plain = [1, 2, 3]
    const hidden = plain.slice()
    Object.defineProperty(hidden, 'workingScale', { value: 0.1 })
    assert.notEqual(createExactDataKey(hidden), createExactDataKey(plain))
    const noncanonical = plain.slice()
    noncanonical['01'] = 2
    assert.notEqual(createExactDataKey(noncanonical), createExactDataKey(plain))
    const symbolic = plain.slice()
    symbolic[Symbol('hidden')] = 1
    assert.equal(createExactDataKey(symbolic), null)
    let calls = 0
    const accessor = plain.slice()
    Object.defineProperty(accessor, '1', {
        get() {
            calls += 1
            return 2
        }
    })
    assert.equal(createExactDataKey(accessor), null)
    assert.equal(calls, 0)
    const cyclic = plain.slice()
    cyclic.push(cyclic)
    assert.equal(createExactDataKey(cyclic), null)
})

test('adjacent binary64 values retain their scalar encodings across holes, nested arrays and extra fields', () => {
    const nanBits = new DataView(new ArrayBuffer(8))
    nanBits.setFloat64(0, NaN)
    const nanKey = 'n' + String.fromCharCode(nanBits.getUint16(0), nanBits.getUint16(2), nanBits.getUint16(4), nanBits.getUint16(6))
    nanBits.setBigUint64(0, 0xfff8000000001202n)
    const numberEncodings = [
        [0, 'n\u0000\u0000\u0000\u0000'],
        [-0, 'n\u8000\u0000\u0000\u0000'],
        [Number.MIN_VALUE, 'n\u0000\u0000\u0000\u0001'],
        [Number.MAX_VALUE, 'n\u7fef\uffff\uffff\uffff'],
        [Infinity, 'n\u7ff0\u0000\u0000\u0000'],
        [-Infinity, 'n\ufff0\u0000\u0000\u0000'],
        [NaN, nanKey],
        [nanBits.getFloat64(0), nanKey],
        [Math.PI, 'n\u4009\u21fb\u5444\u2d18'],
        [1, 'n\u3ff0\u0000\u0000\u0000']
    ]
    for (const [first, firstKey] of numberEncodings) {
        assert.equal(createExactDataKey(first), firstKey)
        for (const [second, secondKey] of numberEncodings) {
            const values = [first, second, first, undefined, [second, first], second]
            delete values[3]
            Object.defineProperty(values, 'scale', { value: first })
            const prefix = 'a6:' + firstKey + secondKey + firstKey
            const suffix = 'a2:' + secondKey + firstKey + 'p0:' + secondKey + 'p1:s5:scale' + firstKey
            assert.equal(createExactDataKey(values), prefix + 'h' + suffix)
            values[3] = undefined
            assert.equal(createExactDataKey(values), prefix + 'u' + suffix)
        }
    }
})
