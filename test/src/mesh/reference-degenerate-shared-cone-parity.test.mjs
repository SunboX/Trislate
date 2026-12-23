import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildDegenerateSharedConeFixture } from '../helpers/degenerate-shared-cone-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const variations = [
    {},
    { rotated: true },
    { radius: 1.8, height: 4.1, tiny: 0.00005 },
    { radius: 4, height: 2, tiny: 0.00002, scale: 2 },
    { faceSameSense: true }
]

for (const variation of variations) {
    for (const linearUnit of ['millimeter', 'meter']) {
        test(`shared degenerate cone trim follows reference transfer ${JSON.stringify({...variation, linearUnit })}`, async () => {
            const bytes = buildDegenerateSharedConeFixture(variation)
            const parameters = { linearUnit }
            const source = await ReadStepFile(bytes, parameters)
            const reference = (await referencePromise).ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(source, reference, { strictRender: true, exactAttributes: true })
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
        })
    }
}
