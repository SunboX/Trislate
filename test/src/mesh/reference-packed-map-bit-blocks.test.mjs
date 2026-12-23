import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { PackedMap } from '../../../src/mesh/sampler/bspline/polygons/packed-tables.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('packed masks and direct traversal reproduce reference for all 32 bits, sparse blocks, removals and rehashes', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const map = new PackedMap()
    const operations = []
    let state = 913
    /** Compares complete traversal and bucket capacity with the compiled reference container. */
    function check() {
        const expected = reference.TracePackedIntegerMap(operations)
        assert.equal(expected.success, true)
        assert.equal(map.bucketCount, expected.nbBuckets)
        assert.deepEqual(
            map.computedEntries().map(([id]) => id),
            expected.order
        )
        const visited = []
        map.forEachInBucketOrder((value, id) => {
            assert.equal(value, id * 3)
            visited.push(id)
        })
        assert.deepEqual(visited, expected.order)
        const clone = map.clone()
        assert.deepEqual(clone.computedEntries(), map.computedEntries())
        clone.clear()
        clone.set(31, 123)
        assert.deepEqual(
            map.computedEntries().map(([id]) => id),
            expected.order
        )
    }
    for (const base of [0, 32, 3232, 2147483616]) {
        for (let bit = 31; bit >= 0; bit -= 1) {
            const id = base + bit
            map.set(id, id * 3)
            operations.push({ operation: 'add', value: id })
        }
        check()
    }
    for (let index = 0; index < 1800; index += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        const id = (state >>> 3) % 13000
        const operation = index % 4 === 0 ? 'remove' : 'add'
        operations.push({ operation, value: id })
        if (operation === 'add') map.set(id, id * 3)
        else map.delete(id)
        if (index % 150 === 0) check()
    }
    for (const value of [1009, 2003]) {
        map.resize(value)
        operations.push({ operation: 'resize', value })
        check()
    }
    map.clear()
    operations.push({ operation: 'clear' })
    check()
    map.set(31, 93)
    operations.push({ operation: 'add', value: 31 })
    check()
})
