import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

test('reference packed integer map diagnostics preserve mutable membership and expose bucket growth', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    const operations = Array.from({ length: 130 }, (_, index) => ({ operation: 'add', value: index * 32 }))
    operations.push({ operation: 'remove', value: 64 }, { operation: 'add', value: 64 }, { operation: 'remove', value: 96 })
    const result = importer.TracePackedIntegerMap(operations)

    assert.equal(result.success, true)
    assert.equal(result.order.length, 129)
    assert.ok(result.order.includes(64))
    assert.ok(!result.order.includes(96))
    assert.ok(result.nbBuckets > 101)
    assert.equal(result.bucketCounts.length, operations.length)
    assert.deepEqual([...result.order].sort((a, b) => a - b), operations.slice(0, 130).map((item) => item.value).filter((id) => id !== 96))
    assert.equal(importer.TracePackedIntegerMap([{ operation: 'add', value: NaN }]).success, false)
    assert.equal(importer.TracePackedIntegerMap([null]).success, false)
})
