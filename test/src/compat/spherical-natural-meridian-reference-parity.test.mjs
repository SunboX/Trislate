import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

test('shifted natural spherical boundaries retain reference meridians and pole vertices', async () => {
    for (const radius of [0.13, 1.3]) {
        for (const splineArcs of [false, true]) {
            const bytes = buildCircularSphericalTrimFixture({
                radius,
                splineArcs,
                sameSense: false,
                axis: [-0.4, 0.8, -0.3],
                permutation: [2, 0, 1],
                translation: [-2.7, 0.43, 9.1]
            })
            for (const parameters of [
                null,
                { linearUnit: 'inch' },
                { linearUnit: 'foot' },
                { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 }
            ]) {
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.deepStrictEqual(actual, expected)
            }
        }
    }
})
