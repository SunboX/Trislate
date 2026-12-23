import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildCurveBoundedAnalyticFixture } from '../helpers/curve-bounded-analytic-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()
for (const options of [
    {},
    { radius: 1.3, height: 0.47, u0: 2.7, u1: 4.9, reverse: true },
    { radius: 4.1, height: 9.7, u0: -0.37, u1: 1.2, phase: 1.7, permutation: [2, 0, 1] },
    { angle: 0.37 },
    { radius: 1.3, height: 0.47, angle: 0.61, u0: 2.7, u1: 4.9, reverse: true }
]) {
    test(`translated analytic composite wires retain reference frontiers ${JSON.stringify(options)}`, async () => {
        const reference = await referencePromise
        const bytes = buildCurveBoundedAnalyticFixture(options)
        for (const parameters of [null, { angularDeflection: 0.4 }, { linearUnit: 'inch' }]) {
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            assert.ok(expected.meshes[0].index.array.length > 0)
            const comparison = compareReferenceResults(actual, expected)
            assert.equal(comparison.equal, true, `${JSON.stringify(parameters)}: ${JSON.stringify(comparison)}`)
        }
    })
}
