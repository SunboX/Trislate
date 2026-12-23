import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const oblique = { axis: [0.3, 0.53, 0.79], seam: 1.7, curvedTrim: true, faceSameSense: false }

const controls = [
    ['reversed oblique wire at default deflection', oblique, null],
    ['reversed oblique wire in inches', oblique, { linearUnit: 'inch' }],
    [
        'reversed oblique wire with interior refinement',
        oblique,
        { linearDeflectionType: 'absolute_value', linearDeflection: 0.035, angularDeflection: 0.37 }
    ],
    ['forward oblique wire', { ...oblique, faceSameSense: true }, null],
    [
        'negative extrusion axis and shifted ellipse seam',
        { axis: [0.29, -0.91, -0.31], major: 3.34, minor: 2.22, height: 2.91, seam: 4.67, curvedTrim: true, faceSameSense: false },
        { linearUnit: 'centimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.0049, angularDeflection: 0.61 }
    ],
    [
        'circular basis with a curved notch',
        { ...oblique, circle: true },
        { linearUnit: 'foot', linearDeflectionType: 'absolute_value', linearDeflection: 0.00021, angularDeflection: 0.81 }
    ]
]

for (const [name, geometry, parameters] of controls) {
    test(`topology repair extrusion wire projection order matches reference for ${name}`, async () => {
        const bytes = buildPeriodicNotchedExtrusionFixture(geometry)
        const expected = (await reference).ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.ok(expected.meshes[0].index.array.length > 0)
        assert.deepStrictEqual(actual, expected)
    })
}
