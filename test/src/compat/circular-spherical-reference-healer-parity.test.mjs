import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Requires complete reference topology and the established rendered-face attribute tolerances.
 * @param {object} actual Imported mesh with a single spherical trim.
 * @param {object} expected Independently meshed trim.
 * @returns {void}
 */
function assertReferenceFace(actual, expected) {
    const comparison = compareReferenceMesh(actual, expected)
    assert.equal(comparison.equal, true, JSON.stringify(comparison))
    assert.ok(comparison.attributes.position.maximumDistance < 1e-9, JSON.stringify(comparison.attributes.position))
    assert.ok(comparison.attributes.normal.maximumDistance < 1e-7, JSON.stringify(comparison.attributes.normal))
}

for (const variant of [
    { radius: 3.7 },
    { radius: 5.1, splitArc: true, permutation: [1, 2, 0], sameSense: false },
    { radius: 1.9, splitArc: true, axis: [-0.4, 0.8, -0.3], permutation: [2, 0, 1], translation: [-11.7, 4.3, 9.1] }
]) {
    test(`circular spherical wires retain reference ranges and graphs ${JSON.stringify(variant)}`, async (context) => {
        const bytes = buildCircularSphericalTrimFixture(variant)
        for (const parameters of [
            null,
            { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.0031, angularDeflection: 0.39 }
        ]) {
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            await context.test(JSON.stringify(parameters), () => assertReferenceFace(actual.meshes[0], expected.meshes[0]))
        }
    })
}

test('small spherical trims retain reference cavity triangles and scaled insertion tolerance across output units', async (context) => {
    for (const variant of [
        { radius: 0.05, axis: [-Math.SQRT1_2, Math.SQRT1_2, 0] },
        { radius: 0.13, permutation: [1, 2, 0] },
        { radius: 0.031, permutation: [2, 0, 1], translation: [-0.73, 1.17, 2.31] }
    ]) {
        const bytes = buildCircularSphericalTrimFixture(variant)
        for (const parameters of [{ linearUnit: 'meter' }, { linearUnit: 'foot' }, null]) {
            await context.test(JSON.stringify({ variant, parameters }), async () => {
                const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.equal(actual.success, true)
                assertReferenceFace(actual.meshes[0], expected.meshes[0])
            })
        }
    }
})
