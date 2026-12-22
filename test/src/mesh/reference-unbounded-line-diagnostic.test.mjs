import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePromise = require(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

test('reference unbounded-line diagnostic reports coincident and disjoint trimmed lines', async () => {
    const reference = await referencePromise
    const input = {
        firstOrigin: [0, 0],
        firstDirection: [1, 0],
        secondOrigin: [2, 0],
        secondDirection: [-1, 0],
        range: [-1, 3]
    }
    const overlap = reference.TraceUnboundedLineIntersection(input)
    assert.equal(overlap.success, true)
    assert.deepEqual(overlap.points, [])
    assert.deepEqual(overlap.segments, [[-1, 3, 3, -1]])
    const disjoint = reference.TraceUnboundedLineIntersection({ ...input, secondOrigin: [2, 1] })
    assert.equal(disjoint.success, true)
    assert.deepEqual(disjoint.points, [])
    assert.deepEqual(disjoint.segments, [])
})
