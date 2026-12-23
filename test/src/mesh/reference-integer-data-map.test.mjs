import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { IntegerDataMap } from '../../../src/mesh/sampler/bspline/polygons/cavity-edge-workspace.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('integer data-map preserves reference transient growth, duplicate binds, removals and rehash order', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const map = new IntegerDataMap()
    const operations = []
    /** Applies the same mutation to JavaScript and the compiled reference diagnostic. */
    function apply(operation, value) {
        operations.push({ operation, value })
        if (operation === 'add') map.set(value, value)
        else if (operation === 'remove') map.delete(value)
        else if (operation === 'clear') map.clear()
        else map.resize(value)
    }
    /** Compares capacity and every key against the reference container. */
    function check() {
        const expected = reference.TraceIntegerDataMap(operations)
        assert.equal(expected.success, true)
        assert.equal(map.bucketCount, expected.nbBuckets)
        assert.deepEqual(map.computedKeys(), expected.order)
        assert.deepEqual(
            map.computedEntries(),
            expected.order.map((key) => [key, key])
        )
    }
    check()
    for (let index = 0; index < 102; index += 1) apply('add', 37 * index + 1)
    check()
    assert.equal(map.bucketCount, 101)
    // Insertion checks the load factor before looking up an existing key. Deleting the triangle
    // removes that key. The resulting 101-entry cavity retains 1009 buckets.
    apply('add', 1)
    apply('remove', 1)
    check()
    assert.equal(map.bucketCount, 1009)
    let state = 913
    for (let index = 0; index < 4000; index += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        const key = (state >>> 3) % 13000
        apply(index % 4 === 0 ? 'remove' : 'add', key)
        if (index % 250 === 0) check()
    }
    for (const value of [5003, 10007]) {
        apply('resize', value)
        check()
    }
    apply('clear')
    check()
    for (const value of [23, 1024, 23, 35]) apply('add', value)
    check()
})
