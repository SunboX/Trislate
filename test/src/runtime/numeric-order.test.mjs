import assert from 'node:assert/strict'
import test from 'node:test'
import { createStorageCheck } from '../helpers/storage-check.mjs'
import { NumericOrder } from '../../../src/runtime/numeric-order.mjs'

test('numbers are ordered in a new array', () => {
    const values = Object.freeze([3.5, -1.25, 2, -1.25, 0.5])
    const ordered = NumericOrder.ascending(values)

    assert.deepEqual(ordered, [-1.25, -1.25, 0.5, 2, 3.5])
    assert.deepEqual(values, [3.5, -1.25, 2, -1.25, 0.5])
    assert.notEqual(ordered, values)
    assert.deepEqual(NumericOrder.ascending([]), [])
})

test('the order repeats toSorted for signed zeros, infinities and incomparable numbers', () => {
    const inputs = [
        [0, -0, 1.5, -0, 0],
        [Infinity, 2.5, -Infinity, -0, 0],
        [2.5, NaN, 1.5, -1.5, NaN, 0.5],
        Array.from({ length: 200 }, (_, index) => Math.sin(index * 7) * 10)
    ]
    for (const values of inputs) {
        const ordered = NumericOrder.ascending(values)
        const expected = values.toSorted((first, second) => first - second)
        assert.equal(ordered.length, expected.length)
        assert.ok(ordered.every((value, index) => Object.is(value, expected[index])))
    }
})

test('an ordered range keeps the unboxed storage of its source', () => {
    const isUnboxed = createStorageCheck('double')
    const range = [1.5, 0.5]

    assert.equal(isUnboxed(range), true)
    assert.equal(isUnboxed(NumericOrder.ascending(range)), true)
    // The reason for this helper: the built-in copy of the same numbers is a generic array.
    assert.equal(isUnboxed(range.toSorted((first, second) => first - second)), false)
})
