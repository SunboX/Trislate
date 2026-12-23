import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSphericalCircularWireFixture } from '../helpers/spherical-circular-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

test('spherical circular split ranges retain reference vertices and tessellation in transferred units', async () => {
    const cases = [
        { geometry: { radius: 0.8, latitudeOffset: 0.09 }, parameters: null },
        {
            geometry: { radius: 0.8, latitudeOffset: 0.09, placement: { permutation: [2, 0, 1], translation: [0.25, -0.375, 0.625] } },
            parameters: { linearUnit: 'foot' }
        },
        {
            geometry: { radius: 1.3, latitudeOffset: -0.12, placement: { permutation: [1, 2, 0], translation: [-4.2, 1.7, 2.5] } },
            parameters: { linearUnit: 'inch' }
        },
        { geometry: { radius: 2.7 }, parameters: null },
        { geometry: { radius: 0.8, axisAngle: 0.1 }, parameters: null },
        {
            geometry: { radius: 1.3, axisAngle: 0.1, placement: { permutation: [1, 2, 0], translation: [-4.2, 1.7, 2.5] } },
            parameters: { linearUnit: 'inch' }
        }
    ]
    for (const { geometry, parameters } of cases) {
        const bytes = buildSphericalCircularWireFixture(geometry)
        assert.deepStrictEqual(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters))
    }
})
