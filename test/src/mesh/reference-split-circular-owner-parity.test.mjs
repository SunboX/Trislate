import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildSplitAnnulusOwnerFixture } from '../helpers/split-annulus-owner-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const variations = [
    {},
    { reverse: true },
    { rotated: true, phase: 0.41 },
    { radius: 5.7, gap: 0.011, phase: 0.81, upperPhase: 0.23 },
    { radius: 11.1, gap: 0.027, phase: 0.71, upperPhase: 1.1, reverse: true }
]

for (const parametric of [false, true]) {
    for (const variation of variations) {
        test(`shared split circular polygons retain reference geometry ${JSON.stringify({...variation, parametric })}`, async () => {
            const bytes = buildSplitAnnulusOwnerFixture({ ...variation, parametric })
            const parameters = {
                linearDeflectionType: 'absolute_value',
                linearDeflection: (variation.radius ?? 8.3) * 0.02,
                angularDeflection: 1
            }
            const source = await ReadStepFile(bytes, parameters)
            const reference = (await referencePromise).ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(source, reference, { strictRender: true, exactAttributes: true })
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
        })
    }
}
