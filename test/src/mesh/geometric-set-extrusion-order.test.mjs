import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { encodePhysicalExtrusionBounds } from '../helpers/physical-extrusion-bounds.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

test('control retries coincident vertex IDs on both sides of a rational extrusion basis knot', async () => {
    const reference = await referencePromise
    const bytes = buildFiniteExtrusionFixture(false, 'rational-bspline')
    for (const parameters of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.5 }]) {
        const expected = reference.ReadStepFile(bytes, parameters)
        assert.ok(expected.meshes[0].index.array.length > 0)
        // Replaying the retained node changes triangle traversal and the float sums of adjacent normals.
        assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
    }
})

for (const basis of ['bspline', 'circle', 'ellipse']) {
    test(`natural ${basis} extrusion edges retain reference physical links and ordered triangles across units`, async () => {
        const reference = await referencePromise
        for (const inches of [false, true]) {
            const bytes = buildFiniteExtrusionFixture(inches, basis)
            for (const linearUnit of ['millimeter', 'foot']) {
                const parameters = { linearUnit }
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reference.ReadStepFile(encodePhysicalExtrusionBounds(bytes, parameters), parameters)
                const comparison = compareReferenceResults(actual, expected)
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
                for (const mesh of comparison.meshes) {
                    assert.equal(mesh.triangleOrder.equal, true, JSON.stringify(mesh.triangleOrder))
                    assert.equal(mesh.attributes.position.maximumFloat32Delta, 0, 'Reference Float32 positions')
                }
            }
        }
    })
}
