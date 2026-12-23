import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const variant of [
    { scale: 1, firstMeridianPhase: 2.3, splitAngle: 0.7, secondMeridianAngle: 1.2 },
    { scale: 3.7, firstMeridianPhase: 1.9, splitAngle: 0.41, secondMeridianAngle: 2.4, rotated: true },
    { scale: 0.6, firstMeridianPhase: 2.1, splitAngle: 0.53, secondMeridianAngle: 1.7, reversed: false }
]) {
    test(`toroidal missing-seam replacements reach a shared planar meridian cap ${JSON.stringify(variant)}`, async () => {
        const bytes = buildSplitMeridianTorusFixture({ ...variant, secondMeridianClosed: true, capFirstMeridian: true })
        const reference = await referencePromise
        for (const parameters of [
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.015 * variant.scale, angularDeflection: 0.5 },
            { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.001 * variant.scale, angularDeflection: 0.39 }
        ]) {
            const actual = await ReadStepFile(bytes, parameters)
            const expected = reference.ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(actual, expected)
            assert.equal(comparison.equal, true, `${JSON.stringify(parameters)}: ${JSON.stringify(comparison)}`)
        }
    })
}
