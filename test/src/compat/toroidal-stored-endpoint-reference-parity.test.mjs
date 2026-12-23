import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const options of [
    {},
    { major: 6.7, minor: 1.4, u0: Math.PI, u1: Math.PI * 1.5, v0: Math.PI * 1.5, v1: Math.PI * 2, phase: 0.72 },
    { sameSense: false },
    { major: 6.7, minor: 1.4, u0: 1.2, u1: 2.1, v0: 2.3, v1: 3.4, phase: 0.72, sameSense: false },
    {
        major: 3.8,
        minor: 0.6,
        u0: -0.27,
        u1: 0.93,
        v0: -0.89,
        v1: 0.31,
        phase: 1.23,
        permutation: [1, 2, 0],
        translation: [-3.7, 7.1, 2.9],
        sameSense: false
    }
]) {
    test(`stored torus pcurves retain reference circular rectangle geometry ${JSON.stringify(options)}`, async () => {
        const reference = await referencePromise
        const bytes = buildToroidalRectangleFixture(options)
        for (const parameters of [
            null,
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.41 },
            { linearUnit: 'inch' }
        ]) {
            const actual = await ReadStepFile(bytes, parameters)
            const expected = reference.ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(actual, expected)
            assert.equal(comparison.equal, true, `${JSON.stringify(parameters)}: ${JSON.stringify(comparison)}`)
        }
    })
}
