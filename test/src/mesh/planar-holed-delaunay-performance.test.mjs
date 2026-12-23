import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPerforatedPlate } from '../helpers/planar-plate-fixtures.mjs'
import { createRequire } from 'node:module'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { summarizeImportResult } from '../../../tools/profile-src-import.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('constrained planar triangulation retains the complete perforated plate', { timeout: 120_000 }, async () => {
    const count = 18
    const bytes = buildPerforatedPlate(count)
    const options = { linearDeflectionType: 'absolute_value', linearDeflection: 0.002 }
    const result = await ReadStepFile(bytes, options)
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const expected = reference.ReadStepFile(bytes, options)
    const summary = summarizeImportResult(result)

    assert.equal(summary.success, true)
    assert.equal(summary.meshCount, 1)
    // Four corners plus 61 sampled vertices per circular trim. Euler's relation adds two triangles per hole.
    assert.equal(summary.vertexCount, 4 + 61 * count ** 2)
    assert.equal(summary.triangleCount, summary.vertexCount + 2 * count ** 2 - 2)
    // A JS snapshot hash freezes incidental vertex/triangle allocation order.
    // The reference oracle checks the complete hierarchy, face spans and geometry.
    assert.equal(compareReferenceResults(result, expected, { strictRender: true }).equal, true)
})
