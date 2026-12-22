import assert from 'node:assert/strict'
import test from 'node:test'
import { createExactDataKey, createExactDataTupleKey } from '../../../src/runtime/exact-data-key.mjs'

test('private tuple encoding is byte-identical for exceptional scalars, sparse arrays and hidden fields', () => {
    const sparse = new Array(4)
    sparse[2] = -0
    const hidden = [1, 2]
    Object.defineProperty(hidden, 'scale', { value: 0.01 })
    hidden['01'] = 7
    const shared = { pole: [3.1, -0, Number.MIN_VALUE] }
    const tuples = [
        [],
        [undefined, null, false, true, '', '[]'],
        [0, -0, NaN, Infinity, -Infinity, Number.MAX_VALUE],
        [sparse, hidden, { missing: undefined }],
        [shared, shared, Object.assign(Object.create(null), { working: shared })]
    ]
    for (const values of tuples) assert.equal(createExactDataTupleKey(...values), createExactDataKey(values))
    const before = createExactDataTupleKey(shared)
    shared.pole[1] = 0
    assert.notEqual(createExactDataTupleKey(shared), before, 'nested mutable data is inspected on every invocation')
})

test('tuple encoding rejects unsafe nested data without invoking accessors or hooks', () => {
    let calls = 0
    const accessor = [1, 2]
    Object.defineProperty(accessor, '0', {
        /** Records a read that the exact encoder must never perform. */
        get() {
            calls += 1
            return 1
        }
    })
    const symbolic = [1]
    symbolic[Symbol('hidden')] = 2
    const cyclic = { next: null }
    cyclic.next = cyclic
    const hooked = {
        /** Records a hook that plain-data encoding must never invoke. */
        toJSON() {
            calls += 1
            return 1
        }
    }
    for (const value of [accessor, symbolic, cyclic, hooked, new Date(0), 1n, Symbol('input'), () => 1]) {
        assert.equal(createExactDataTupleKey('projection', value), null)
        assert.equal(createExactDataTupleKey('projection', value), createExactDataKey(['projection', value]))
    }
    assert.equal(calls, 0)
})
