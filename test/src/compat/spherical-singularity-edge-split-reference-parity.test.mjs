import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildSingularCircleFixture } from '../helpers/spherical-singularity-circle-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const geometry of [
    { radius: 3.7, phase: 0, sameSense: false, permutation: [0, 1, 2] },
    { radius: 1.3, phase: 0.37, sameSense: false, permutation: [2, 0, 1] },
    { radius: 2.1, phase: 0, sameSense: true, permutation: [1, 2, 0] },
    { radius: 1.7, phase: 0.41, sameSense: false, permutation: [0, 1, 2], sharedLoop: false }
]) {
    test(`spherical pole crossings split shared physical circles ${JSON.stringify(geometry)}`, async (t) => {
        const bytes = buildSingularCircleFixture(geometry)
        for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
            await t.test(linearUnit, async () => {
                const parameters = { linearUnit }
                const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    })
}
