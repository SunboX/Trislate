import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Returns the position multiset used by one face after renderer conversion. */
function facePositions(mesh, faceIndex, quantize = Math.fround) {
    const face = mesh.brep_faces[faceIndex]
    const vertices = new Set(mesh.index.array.slice(face.first * 3, (face.last + 1) * 3))
    return [...vertices].map((index) => mesh.attributes.position.array.slice(3 * index, 3 * index + 3).map(quantize).join(',')).sort()
}

test('healed torus C1 curves use the reference absolute tolerance in converted working units', async () => {
    const bytes = buildSplitMeridianTorusFixture({ scale: 0.27, millimetersPerUnit: 25.4, rotated: true })
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    const expected = reference.ReadStepFile(bytes, null)
    const actual = await ReadStepFile(bytes, null)
    assert.equal(expected.success, true)
    assert.equal(actual.success, true)
    assert.deepEqual(facePositions(actual.meshes[0], 0), facePositions(expected.meshes[0], 0))
})

for (const options of [
    { scale: 0.5, millimetersPerUnit: 25.4, lengthUnitName: 'inch' },
    { scale: 0.5, millimetersPerUnit: 25.4 },
    { scale: 0.8, millimetersPerUnit: 10, lengthUnitName: 'centimeter', rotated: true }
]) {
    test(`converted synthetic torus retains reference connector stations ${JSON.stringify(options)}`, async () => {
        const bytes = buildSplitMeridianTorusFixture(options)
        const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.15, angularDeflection: 0.5 }
        const expected = reference.ReadStepFile(bytes, params)
        const actual = await ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        assert.equal(actual.success, true)
        assert.equal(actual.meshes[0].index.array.length, expected.meshes[0].index.array.length)
        const quantize = (value) => Math.round(value * 1e5)
        assert.deepEqual(facePositions(actual.meshes[0], 0, quantize), facePositions(expected.meshes[0], 0, quantize))
    })
}
