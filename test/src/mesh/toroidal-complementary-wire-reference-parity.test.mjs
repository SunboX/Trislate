import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const geometry = { major: 7.2, minor: 2, lower: -0.7, upper: 2.1, notch: 1.3, seam: 0.8 }
const parameters = [
    { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0038, angularDeflection: 0.335 },
    { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.00077, angularDeflection: 0.45 },
    { linearUnit: 'foot', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.006, angularDeflection: 0.6 }
]

for (const [name, options] of [
    ['ordinary material side', {}],
    ['complementary material side', { sameSense: false }],
    ['companion bound first', { sameSense: false, lowerFirst: true }],
    ['seam-coincident meridian with independent curve orientation', { sameSense: false, seam: 2.15, reverseUpperCurve: true }],
    ['complement across a shifted latitude period', { sameSense: false, lower: geometry.lower + 2 * Math.PI, upper: geometry.upper + 2 * Math.PI, notch: geometry.notch + 2 * Math.PI }]
]) {
    test(`toroidal U-open wires retain the compiled reference mesh for the ${name}`, async () => {
        const reference = await referencePromise
        const bytes = buildPeriodicNotchedTorusFixture({ ...geometry, ...options })
        const rotated = buildStepFaceSubsetFixture(new TextDecoder().decode(bytes), 55, { permutation: [2, 0, 1], translation: [2, -1.4, 3.7] })
        for (const [index, settings] of parameters.entries()) {
            const input = index === 1 ? rotated : bytes
            const expected = reference.ReadStepFile(input, settings)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes[0].index.array.length > 0)
            assert.deepStrictEqual(await ReadStepFile(input, settings), expected, `${settings.linearUnit} ${settings.linearDeflectionType}`)
        }
    })
}
