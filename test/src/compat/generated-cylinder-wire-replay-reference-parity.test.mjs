import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const variants = [
    {},
    { radius: 3.8, height: 6.7, rotated: true },
    { radius: 2.1, height: 8.9, scale: 1.7, faceSameSense: true },
    { firstAngle: -1.3, secondAngle: 4.2, rotated: true },
    { holes: [{ startAngle: 1.2, endAngle: 1.9, splineRails: true }] }
]
for (const options of variants) {
    for (const params of [
        null,
        { linearUnit: 'inch' },
        { linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.4 }
    ]) {
        test(`generated cylinder replay matches reference ${JSON.stringify({ options, params })}`, async () => {
            const bytes = buildSeparateCircularCylinderFixture(options)
            const expected = reference.ReadStepFile(bytes, params)
            const actual = await ReadStepFile(bytes, params)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assert.deepEqual(actual, expected)
        })
    }
}

test('a reconstructed cylinder seam retains the physical edge tolerance in the face deflection', async () => {
    const params = { linearUnit: 'meter', linearDeflectionType: 'absolute_value', linearDeflection: 6e-6, angularDeflection: 0.7 }
    for (const geometry of [
        { radius: 1.3, height: 7.1, firstAngle: 0.45, secondAngle: 1.2 },
        { radius: 2.1, height: 4.3, rotated: true, firstAngle: 0.22, secondAngle: 2.2, holes: [{ startAngle: 0.8, endAngle: 1.36 }] }
    ]) {
        const bytes = buildSeparateCircularCylinderFixture(geometry)
        const expected = reference.ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        assert.deepEqual(await ReadStepFile(bytes, params), expected)
    }
})
