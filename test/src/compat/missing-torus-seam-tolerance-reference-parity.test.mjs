import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const variant of [
    { secondMeridianAngle: Math.PI / 2 },
    { secondMeridianAngle: 2.1, scale: 0.7, rotated: true },
    { secondMeridianAngle: 1.3, scale: 2, firstMeridianPhase: 0.8 }
]) {
    test(`constructed latitude seam tolerance preserves reference working-unit refinement: ${JSON.stringify(variant)}`, async () => {
        const bytes = buildSplitMeridianTorusFixture({ ...variant, secondMeridianClosed: true })
        const reference = await referencePromise
        for (const linearUnit of ['millimeter', 'foot', 'meter']) {
            const parameters = { linearUnit }
            const actual = await ReadStepFile(bytes, parameters)
            const expected = reference.ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true })
            assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))
        }
    })
}
