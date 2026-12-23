import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildDegeneratePeriodicSurfaceFixture } from '../helpers/degenerate-periodic-surface-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const pole = Math.acos(-0.73 / 1.19)

/** Returns mesh metadata independently of its numeric buffers. */
function meshMetadata(mesh) {
    return Object.fromEntries(Object.entries(mesh).filter(([key]) => key !== 'attributes' && key !== 'index'))
}

for (const options of [
    { latitude: -0.4, linearUnit: 'millimeter' },
    { latitude: 1.825646930321501, boundSameSense: false, linearUnit: 'inch' },
    { latitude: -7, boundSameSense: false, linearUnit: 'inch' },
    { latitude: 9, linearUnit: 'millimeter' },
    { latitude: 6.5, pcurveDirection: -1, linearUnit: 'inch' },
    { latitude: 0.3, phase: 0.37, linearUnit: 'millimeter' },
    { phase: (1e-7 / (0.73 + 1.19)) * 0.99999999, rotated: true, pcurveDirection: -1, linearUnit: 'millimeter' },
    { phase: (1e-7 / (0.73 + 1.19)) * 1.00000001, rotated: true, pcurveDirection: -1, linearUnit: 'millimeter' },
    { latitude: pole, linearUnit: 'inch' },
    { radius: 1.5, minorRadius: 2, latitude: -0.4, linearUnit: 'inch' },
    { latitude: 0.3, radialOffset: 1e-6, linearUnit: 'inch' },
    { latitude: 2.7, rotated: true, faceSameSense: false, linearUnit: 'millimeter', linearDeflection: 0.035 }
]) {
    test(`periodic spindle wire retains reference geometry: ${JSON.stringify(options)}`, async () => {
        const { linearUnit, linearDeflection, ...fixture } = options
        const bytes = buildDegeneratePeriodicSurfaceFixture({ ...fixture, origin: [1.23, -0.74, 2.37] })
        const params = {
            linearUnit,
            ...(linearDeflection === undefined
                ? {}
                : { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection: 0.41 })
        }
        const expected = (await referencePromise).ReadStepFile(bytes, params)
        const actual = await ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        assert.equal(actual.success, expected.success)
        assert.deepEqual(actual.root, expected.root)
        assert.equal(actual.meshes.length, expected.meshes.length)
        for (let index = 0; index < actual.meshes.length; index += 1) {
            const mesh = actual.meshes[index]
            const reference = expected.meshes[index]
            assert.deepEqual(meshMetadata(mesh), meshMetadata(reference))
            assert.deepEqual(mesh.index?.array, reference.index?.array)
            assert.deepEqual(mesh.attributes.position?.array, reference.attributes.position?.array)
            assert.deepEqual(mesh.attributes.normal?.array, reference.attributes.normal?.array)
        }
    })
}
