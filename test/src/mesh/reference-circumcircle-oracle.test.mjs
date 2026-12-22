import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceModulePath = REFERENCE_DIAGNOSTIC_MODULE

test('circumcircle construction matches the reference for arbitrary point triples', async () => {
    const importer = await require(referenceModulePath)({ print: () => {}, printErr: () => {} })
    assert.equal(typeof importer.TraceDelaunayCircumcircle, 'function')

    const circle = importer.TraceDelaunayCircumcircle([[0, 0], [2, 0], [0, 2]])
    assert.equal(circle.success, true)
    assert.deepEqual(circle.center, [1, 1])
    assert.equal(circle.radius, Math.sqrt(2) + 2 * Number.EPSILON)
    assert.equal(circle.radiusSquared, circle.radius * circle.radius)

    assert.equal(importer.TraceDelaunayCircumcircle([[0, 0], [1, 0], [2, 1e-310]]).success, false)
    assert.equal(importer.TraceDelaunayCircumcircle([[0, 0], [1, 0], [Number.NaN, 1]]).success, false)
})
