import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { ReadVrmlFile } from '../../../src/api/vrml-importer.mjs'
import { createVrmlFixture } from '../../helpers/vrml-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)()

/**
 * Returns bounds from the observable output positions without relying on metadata.
 *
 * @param {object} result Import result.
 * @returns {number[]} Minimum and maximum positions along each axis.
 */
function bounds(result) {
    const axes = [[], [], []]
    for (const mesh of result.meshes) {
        Array.from(mesh.attributes.position.array).forEach((value, index) => axes[index % 3].push(value))
    }
    return axes.flatMap((values) => [Math.min(...values), Math.max(...values)])
}

/**
 * Asserts triangle connectivity addresses finite coordinates and normals.
 *
 * @param {object} result Reference or JavaScript result.
 * @returns {void}
 */
function assertValidMesh(result) {
    assert.equal(result.success, true)
    assert.equal(result.meshes.length, 1)
    const mesh = result.meshes[0]
    assert.equal(mesh.index.array.length, 6)
    assert.ok(Array.from(mesh.attributes.position.array).every(Number.isFinite))
    for (const index of mesh.index.array) {
        assert.ok(Number.isInteger(index) && index >= 0 && index < mesh.attributes.position.array.length / 3)
    }
    if (mesh.attributes.normal) {
        assert.ok(Array.from(mesh.attributes.normal.array).every(Number.isFinite))
    }
}

test('reference VRML 2 reader and public JavaScript reader agree on placed mesh bounds, colors, and units', () => {
    assert.equal(typeof reference.ReadVrmlFile, 'function', 'Rebuild the WASM target to include the reference VRML reader')
    for (const translation of [[0, 0, 0], [2, -3, 4]]) {
        const source = createVrmlFixture({ translation })
        for (const linearUnit of ['millimeter', 'meter', 'inch']) {
            const params = { linearUnit }
            const sourceResult = ReadVrmlFile(source, params)
            const referenceResult = reference.ReadVrmlFile(Buffer.from(source), params)
            assertValidMesh(sourceResult)
            assertValidMesh(referenceResult)
            const sourceBounds = bounds(sourceResult)
            bounds(referenceResult).forEach((value, index) => assert.ok(Math.abs(value - sourceBounds[index]) < 1e-3))
            referenceResult.meshes[0].color.forEach((value, index) => {
                assert.ok(Math.abs(value - sourceResult.meshes[0].color[index]) < 1e-6)
            })
        }
    }
})

test('reference ReadFile exposes both VRML aliases and rejects unsupported VRML 1 without a JS fallback', () => {
    for (const format of ['vrml', 'wrl']) {
        assert.equal(reference.ReadFile(format, Buffer.from(createVrmlFixture()), null).success, true)
    }
    for (const source of ['', '#VRML V1.0 ascii\nSeparator {}', 'not VRML']) {
        assert.equal(reference.ReadVrmlFile(Buffer.from(source), null).success, false)
    }
})
