import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('near-seam spherical circle intervals use transferred-coordinate projection tolerances', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    // The vertex displacement is inside declared transfer uncertainty. Its angle
    // crosses the fixed working-unit tolerance for analytic projection after conversion from inches.
    for (const variant of [
        { radius: 3.7, firstAngle: 1e-8, lengthUnit: 'inch' },
        { radius: 1.9, firstAngle: 2e-8, lengthUnit: 'inch', permutation: [2, 0, 1], translation: [-2.7, 1.3, 4.1] }
    ]) {
        const bytes = buildCircularSphericalTrimFixture(variant)
        for (const parameters of [
            null,
            { linearUnit: 'inch' },
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.08, angularDeflection: 0.49 }
        ]) {
            await context.test(JSON.stringify({ variant, parameters }), async () => {
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reference.ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected)
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})
