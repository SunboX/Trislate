import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const axis of [
    [1, 2, 3],
    [-2, 3, 1]
]) {
    for (const circle of [false, true]) {
        for (const curvedTrim of [false, true]) {
            test(`oblique periodic extrusion retains reference projection and rendering: ${axis}, ${circle}, ${curvedTrim}`, async () => {
                const bytes = buildPeriodicNotchedExtrusionFixture({ axis, circle, curvedTrim, seam: 0.41 })
                for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                    const parameters = { linearUnit }
                    const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    assert.equal(expected.success, true)
                    assert.equal(actual.success, true)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))
                }
            })
        }
    }
}
