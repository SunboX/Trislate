import assert from 'node:assert/strict'
import test from 'node:test'
import { createExactDataKey, createExactDataTupleKey, encodeDataTuple } from '../../../src/runtime/exact-data-key.mjs'

const words = new DataView(new ArrayBuffer(8))

/**
 * Encodes one scalar exactly as the documented key format requires: a tag and four big-endian words.
 * @param {number} value Numeric value.
 * @returns {string} Reference scalar encoding.
 */
function referenceNumber(value) {
    words.setFloat64(0, Number.isNaN(value) ? NaN : value, false)
    return (
        'n' +
        String.fromCharCode(words.getUint16(0)) +
        String.fromCharCode(words.getUint16(2)) +
        String.fromCharCode(words.getUint16(4)) +
        String.fromCharCode(words.getUint16(6))
    )
}

/**
 * Reference encoder: one scalar string per number, a hash set for the active path and no grouping.
 * @param {unknown} value Plain data.
 * @param {Set<object>} ancestors Containers on the active path.
 * @returns {string} Exact key.
 * @throws {TypeError} For uncacheable input.
 */
function referenceKey(value, ancestors) {
    if (value === undefined) {
        return 'u'
    }
    if (value === null) {
        return 'l'
    }
    if (typeof value === 'number') {
        return referenceNumber(value)
    }
    if (typeof value === 'boolean') {
        return value ? 't' : 'f'
    }
    if (typeof value === 'string') {
        return 's' + value.length + ':' + value
    }
    if (typeof value !== 'object') {
        throw new TypeError('Uncacheable descriptor')
    }
    const array = Array.isArray(value)
    if ((!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) || ancestors.has(value)) {
        throw new TypeError('Uncacheable descriptor')
    }
    ancestors.add(value)
    try {
        const keys = Reflect.ownKeys(value)
        if (!array) {
            let result = 'o' + keys.length + ':'
            for (const key of keys) {
                if (typeof key !== 'string') {
                    throw new TypeError('Uncacheable symbol key')
                }
                const descriptor = Object.getOwnPropertyDescriptor(value, key)
                if (!('value' in descriptor)) {
                    throw new TypeError('Uncacheable accessor')
                }
                result += 's' + key.length + ':' + key + referenceKey(descriptor.value, ancestors)
            }
            return result
        }
        let result = 'a' + value.length + ':'
        for (let index = 0; index < value.length; index += 1) {
            const descriptor = Object.getOwnPropertyDescriptor(value, index)
            if (descriptor && !('value' in descriptor)) {
                throw new TypeError('Uncacheable accessor')
            }
            result += descriptor ? referenceKey(descriptor.value, ancestors) : 'h'
        }
        let extraProperties = ''
        let count = 0
        for (const key of keys) {
            if (typeof key !== 'string') {
                throw new TypeError('Uncacheable symbol key')
            }
            const index = Number(key)
            if (key === 'length' || (Number.isInteger(index) && index >= 0 && index < value.length && String(index) === key)) {
                continue
            }
            const descriptor = Object.getOwnPropertyDescriptor(value, key)
            if (!('value' in descriptor)) {
                throw new TypeError('Uncacheable accessor')
            }
            count += 1
            extraProperties += 's' + key.length + ':' + key + referenceKey(descriptor.value, ancestors)
        }
        return result + 'p' + count + ':' + extraProperties
    } finally {
        ancestors.delete(value)
    }
}

/**
 * Wraps the reference encoder with the public null-on-failure contract.
 * @param {unknown} value Plain data.
 * @returns {string|null} Reference key, or null for uncacheable input.
 */
function reference(value) {
    try {
        return referenceKey(value, new Set())
    } catch {
        return null
    }
}

/**
 * Deterministic generator so every run covers the same inputs.
 * @param {number} seed Initial state.
 * @returns {() => number} Function returning the next value in [0, 1).
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

const payloadWords = new DataView(new ArrayBuffer(8))

/**
 * Reads the binary64 bit pattern of a number without canonicalising it, so NaN payloads stay visible.
 * @param {number} value Numeric value, including any NaN.
 * @returns {bigint} The 64 bits of the value as an unsigned integer.
 */
function float64Bits(value) {
    payloadWords.setFloat64(0, value, false)
    return payloadWords.getBigUint64(0, false)
}

const specials = [0, -0, NaN, Infinity, -Infinity, Number.MIN_VALUE, Number.MAX_VALUE, 1, -1, Math.PI, 0.1, 255, 256, 65535]

test('number runs of every length and alignment match the scalar reference encoding', () => {
    const random = createRandom(7)
    for (let length = 0; length <= 70; length += 1) {
        const numbers = Array.from({ length }, (_, index) => (index % 5 === 0 ? specials[index % specials.length] : random() * 2e6 - 1e6))
        assert.equal(createExactDataKey(numbers), reference(numbers), `dense length ${length}`)
        assert.equal(createExactDataTupleKey(...numbers), reference(numbers), `tuple length ${length}`)
        for (const interruption of [undefined, null, true, 'n', [], [1, 2, 3, 4, 5], { u: -0 }]) {
            for (let position = 0; position <= Math.min(length, 9); position += 1) {
                const mixed = numbers.slice()
                mixed.splice(position, 0, interruption)
                assert.equal(createExactDataKey(mixed), reference(mixed))
            }
        }
        if (length > 0) {
            const sparse = numbers.slice()
            delete sparse[length >> 1]
            assert.equal(createExactDataKey(sparse), reference(sparse), `hole in length ${length}`)
            const hidden = numbers.slice()
            Object.defineProperty(hidden, 'scale', { value: numbers[0] })
            hidden['01'] = [numbers[0], numbers[0]]
            assert.equal(createExactDataKey(hidden), reference(hidden), `extra fields on length ${length}`)
        }
    }
    assert.equal(createExactDataKey(new Array(40)), reference(new Array(40)))
})

test('a run never leaks ordinates of an earlier, longer run from the shared scratch', () => {
    const long = [11.5, 22.5, 33.5, 44.5]
    for (const short of [[1.5], [1.5, 2.5], [1.5, 2.5, 3.5], [NaN], [-0, NaN], [NaN, -0, NaN]]) {
        createExactDataKey(long)
        assert.equal(createExactDataKey(short), reference(short))
        assert.equal(createExactDataKey([long, short, long, short]), reference([long, short, long, short]))
        assert.equal(createExactDataKey(short[0]), reference(short[0]))
    }
})

test('every NaN payload shares the canonical encoding at each position of a number run', () => {
    // A quiet NaN with a payload, a quiet NaN with the sign bit set and a signalling NaN with a payload.
    const payloads = new Float64Array(new BigUint64Array([0x7ff8000000000001n, 0xfff8000000000000n, 0x7ff0000000000123n]).buffer)
    const canonicalBits = float64Bits(NaN)
    // Placements per position within a group of four whose NaN reached the encoder input with non-canonical bits.
    const observedPayloads = [0, 0, 0, 0]
    for (let length = 1; length <= 9; length += 1) {
        for (let position = 0; position < length; position += 1) {
            for (let which = 0; which < payloads.length; which += 1) {
                // Arrays that start with null keep tagged element storage, which returns each number with the
                // bits it was written with. A packed double array may canonicalise a NaN when it is stored,
                // and the encoder would then never see the payload.
                const values = Array.from({ length }, () => null)
                const expected = Array.from({ length }, () => null)
                for (let index = 0; index < length; index += 1) {
                    values[index] = index === position ? payloads[which] : index + 0.5
                    expected[index] = index === position ? NaN : index + 0.5
                }
                if (float64Bits(Object.getOwnPropertyDescriptor(values, position).value) !== canonicalBits) {
                    observedPayloads[position % 4] += 1
                }
                const label = `payload ${which} at position ${position} of ${length}`
                const key = createExactDataKey(values)
                assert.equal(key, createExactDataKey(expected), label)
                assert.equal(key, reference(values), label)
                // A leading string moves the run by one index: grouping follows the run, not the array index.
                assert.equal(createExactDataKey(['lead', ...values]), createExactDataKey(['lead', ...expected]), `shifted ${label}`)
                assert.equal(createExactDataKey([values, values]), createExactDataKey([expected, expected]), `nested ${label}`)
                assert.equal(createExactDataTupleKey(...values), createExactDataTupleKey(...expected), `tuple ${label}`)
            }
        }
    }
    // Without a visible payload the comparisons above could not tell a canonicalising encoder from one that copies bits.
    assert.deepEqual(
        observedPayloads.map((count) => count > 0),
        [true, true, true, true],
        'this engine hides NaN payloads from the encoder, so the test no longer distinguishes the positions of a run'
    )
})

test('nested geometry descriptors match the reference across depths, repeats and shared children', () => {
    const random = createRandom(99)
    /**
     * Builds nested plain data with pole rows, knot vectors and mixed fields.
     * @param {number} depth Remaining nesting levels.
     * @returns {unknown} Generated value.
     */
    const build = (depth) => {
        const choice = random()
        if (depth === 0 || choice < 0.25) {
            return Array.from({ length: Math.floor(random() * 9) }, () => specials[Math.floor(random() * specials.length)] * random())
        }
        if (choice < 0.5) {
            return Array.from({ length: Math.floor(random() * 5) }, () => build(depth - 1))
        }
        if (choice < 0.6) {
            return [undefined, null, false, 'kind', random()][Math.floor(random() * 5)]
        }
        const shared = build(depth - 1)
        return {
            type: 'surface',
            degree: Math.floor(random() * 5),
            poles: build(depth - 1),
            knots: shared,
            again: shared,
            closed: random() < 0.5
        }
    }
    for (let sample = 0; sample < 400; sample += 1) {
        const value = build(1 + (sample % 7))
        assert.equal(createExactDataKey(value), reference(value))
        assert.equal(createExactDataTupleKey('operation', value, sample), reference(['operation', value, sample]))
    }
})

test('the path stack rejects exactly the cycles the reference rejects and accepts repeated siblings', () => {
    const leaf = [1, 2, 3]
    const repeated = [leaf, leaf, { a: leaf, b: [leaf, [leaf]] }]
    assert.equal(createExactDataKey(repeated), reference(repeated))
    assert.notEqual(createExactDataKey(repeated), null)
    let deep = [0.5]
    for (let level = 0; level < 40; level += 1) {
        deep = level % 2 === 0 ? [deep, level] : { child: deep, level }
    }
    assert.equal(createExactDataKey(deep), reference(deep))
    assert.notEqual(createExactDataKey(deep), null)

    const selfArray = [1, 2]
    selfArray.push(selfArray)
    const selfObject = { next: null }
    selfObject.next = selfObject
    const outer = { inner: { list: [] } }
    outer.inner.list.push(1, 2, 3, 4, 5, outer)
    const middle = { list: [[]] }
    middle.list[0].push(middle.list)
    const viaExtra = [1, 2]
    Object.defineProperty(viaExtra, 'owner', { value: { back: viaExtra } })
    for (const cyclic of [selfArray, selfObject, outer, middle, viaExtra]) {
        assert.equal(reference(cyclic), null)
        assert.equal(createExactDataKey(cyclic), null)
        assert.equal(createExactDataTupleKey(leaf, cyclic), null)
    }
    // A failed computation must not poison later ones, and a finished sibling is no ancestor.
    assert.equal(createExactDataKey([outer.inner.list.slice(0, 5), leaf]), reference([outer.inner.list.slice(0, 5), leaf]))
    assert.equal(createExactDataTupleKey(leaf, [leaf], { leaf }), reference([leaf, [leaf], { leaf }]))
})

test('registered read-only tuple fields keep the same encoding and reset the path for each field', () => {
    const shared = {
        poles: [
            [0, 1, 2],
            [3, 4, 5, 6, 7]
        ],
        knots: [0, 0, 0.5, 1, 1]
    }
    const readOnlyKeys = new WeakMap([[shared, null]])
    const values = [shared, [shared], 'tail', 4, shared]
    assert.equal(encodeDataTuple(values, readOnlyKeys), reference(values))
    assert.equal(readOnlyKeys.get(shared), reference(shared))
    assert.equal(encodeDataTuple(values, readOnlyKeys), reference(values))
    assert.equal(encodeDataTuple(values), reference(values))
})

test('accessors inside or after a number run are rejected without being invoked', () => {
    let calls = 0
    for (let position = 0; position < 7; position += 1) {
        const values = [1, 2, 3, 4, 5, 6, 7]
        Object.defineProperty(values, String(position), {
            /** Records a read that the exact encoder must never perform. */
            get() {
                calls += 1
                return 1
            }
        })
        assert.equal(createExactDataKey(values), null)
        assert.equal(createExactDataKey([[0], values]), null)
    }
    assert.equal(calls, 0)
})
