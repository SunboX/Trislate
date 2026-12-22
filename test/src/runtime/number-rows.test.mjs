import assert from 'node:assert/strict'
import test from 'node:test'
import { NumberRows } from '../../../src/runtime/number-rows.mjs'

test('only lists without any other value are rows', () => {
    for (const row of [[], [0], [NaN, -0, 1.5]]) {
        assert.equal(NumberRows.isRow(row), true)
    }
    for (const list of [['1'], [1, null], [1, undefined], [[1]], [1, { type: 'entity_ref' }], [1n], [true]]) {
        assert.equal(NumberRows.isRow(list), false)
    }
})
