import { ReplayStateExport } from '../../../src/mesh/sampler/bspline/polygons/replay-state-export.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { PackedMap } from '../../../src/mesh/sampler/bspline/polygons/packed-map.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('reference packed-map blocks start at multiples of 32 rather tha one-based element offsets', () => {
    const entries = [1, 32, 3232, 3264].map((id) => [id, true])
    assert.deepEqual(ReplayStateExport.orderEntriesByPackedMap(entries).map(([id]) => id), [3232, 1, 3264, 32])
})

test('sparse packed-map keys do not resize the table according to the highest integer', () => {
    const entries = [1, 3232, 6464].map((id) => [id, true])
    assert.deepEqual(ReplayStateExport.orderEntriesByPackedMap(entries).map(([id]) => id), [6464, 3232, 1])
})

test('a cloned domain keeps reference bucket history when a sparse link collides after frontier removal', async () => {
    const modulePath = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(modulePath)()
    const map = new PackedMap()
    const operations = []
    for (const id of [3231, 0, 32, 63, 1, 31, 3200]) {
        map.set(id, id)
        operations.push({ operation: 'add', value: id })
    }
    map.delete(32)
    operations.push({ operation: 'remove', value: 32 })
    const fork = map.clone()
    const forkOperations = operations.slice()
    for (const id of [3232, 3263, 6464, 32]) {
        fork.set(id, id)
        forkOperations.push({ operation: 'add', value: id })
    }
    assert.deepEqual(map.computedEntries().map(([id]) => id), reference.TracePackedIntegerMap(operations).order)
    assert.deepEqual(fork.computedEntries().map(([id]) => id), reference.TracePackedIntegerMap(forkOperations).order)
    assert.deepEqual([...map.keys()], [3231, 0, 63, 1, 31, 3200])
})

test('packed-map mutation and clone history reproduce the compiled reference iterator', async () => {
    const modulePath = REFERENCE_DIAGNOSTIC_MODULE
    const reference = await createRequire(import.meta.url)(modulePath)({ print: () => {}, printErr: () => {} })
    assert.equal(typeof reference.TracePackedIntegerMap, 'function')
    const operations = [
        ...Array.from({ length: 103 }, (_, index) => ({ operation: 'add', value: index * 3232 + 1 })),
        ...Array.from({ length: 94 }, (_, index) => ({ operation: 'remove', value: index * 3232 + 1 })),
        { operation: 'add', value: 3232 * 120 + 2 },
        { operation: 'resize', value: 1009 },
        { operation: 'add', value: 3232 * 3 + 1 },
        { operation: 'add', value: 3232 * 3 + 2 }
    ]
    const map = new PackedMap()
    const bucketCounts = []
    for (const { operation, value } of operations) {
        if (operation === 'add') {
            map.set(value, true)
        } else if (operation === 'remove') {
            map.delete(value)
        } else {
            map.resize(value)
        }
        bucketCounts.push(map.bucketCount)
    }
    const expected = reference.TracePackedIntegerMap(operations)
    assert.deepEqual(map.computedEntries().map(([key]) => key), expected.order)
    assert.equal(map.bucketCount, expected.nbBuckets)
    assert.deepEqual(bucketCounts, expected.bucketCounts)

    const clone = map.clone()
    assert.deepEqual(clone.computedEntries(), map.computedEntries())
    assert.equal(clone.bucketCount, map.bucketCount)
    // Branches retain independently mutable masks even for keys in the same packed node.
    const existing = 3232 * 3 + 2
    const inserted = 3232 * 3 + 31
    clone.delete(existing)
    clone.set(inserted, true)
    const changed = reference.TracePackedIntegerMap([...operations, { operation: 'remove', value: existing }, { operation: 'add', value: inserted }])
    assert.deepEqual(clone.computedEntries().map(([key]) => key), changed.order)
    assert.deepEqual(map.computedEntries().map(([key]) => key), expected.order)
    clone.clear()
    clone.set(1, true)
    const cleared = reference.TracePackedIntegerMap([...operations, { operation: 'clear' }, { operation: 'add', value: 1 }])
    assert.deepEqual(clone.computedEntries().map(([key]) => key), cleared.order)
    assert.equal(clone.bucketCount, cleared.nbBuckets)
    assert.equal(map.size, expected.order.length, 'Replay branch mutation preserves its source domain')
})

test('selected mesh link IDs retain the fresh packed-map order across sparse blocks, collisions and rehashes', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)()
    const inputs = [
        [1, 94, 2, 31, 32, 3231],
        [3232, 31, 3233, 1, 6465, 96, 6464, 32],
        Array.from({ length: 140 }, (_, index) => ((index * 83) % 140) * 3232 + (index % 32))
    ]
    for (const ids of inputs) {
        const source = new PackedMap()
        const entries = new Map()
        const operations = []
        for (const [index, id] of ids.entries()) {
            entries.set(id, index % 4 !== 0)
            source.set(id, entries.get(id))
            operations.push({ operation: 'add', value: id })
        }
        const sourceOrder = reference.TracePackedIntegerMap(operations).order
        const selected = sourceOrder.filter((id) => entries.get(id))
        const expected = reference.TracePackedIntegerMap(selected.map((id) => ({ operation: 'add', value: id }))).order
        assert.deepEqual(PackedMap.selectKeys(source, Boolean), expected)
        assert.deepEqual(PackedMap.selectKeys(entries, Boolean), expected)
    }
})
