import { createRequire } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Enumerates position keys while retaining coincident seam nodes.
 * @param {import('../../../src/api/types.mjs').ImportMesh} mesh Serialized result.
 * @param {number} faceIndex Face range within the mesh.
 * @returns {string[]} Sorted points quantized to five decimal places.
 */
function facePositionKeys(mesh, faceIndex) {
    const face = mesh.brep_faces[faceIndex]
    const nodes = new Set(mesh.index.array.slice(face.first * 3, (face.last + 1) * 3))
    return [...nodes]
        .map((index) =>
            mesh.attributes.position.array
                .slice(index * 3, index * 3 + 3)
                .map((value) => Math.round(value * 1e5))
                .join(',')
        )
        .sort()
}

/**
 * Compares seam-node attributes and the complete oriented triangle graph.
 * @param {import('../../../src/api/types.mjs').ImportMesh} sourceMesh Importer result.
 * @param {import('../../../src/api/types.mjs').ImportMesh} referenceMesh Comparison result.
 * @param {number} faceIndex Corresponding face range in both meshes.
 * @returns {void}
 */
function assertReferenceTorusFace(sourceMesh, referenceMesh, faceIndex) {
    /**
     * Wraps a face without altering node identity or triangle order.
     * @param {{positions: number[][], normals: number[][], indices: number[]}} face Extracted geometry.
     * @returns {import('../../../src/api/types.mjs').ImportMesh} Single-face comparison mesh.
     */
    function mesh(face) {
        return {
            name: 'face',
            attributes: { position: { array: face.positions.flat() }, normal: { array: face.normals.flat() } },
            index: { array: face.indices },
            brep_faces: [{ first: 0, last: face.indices.length / 3 - 1 }]
        }
    }
    const parity = compareReferenceMesh(mesh(extractPublicFace(sourceMesh, faceIndex)), mesh(extractPublicFace(referenceMesh, faceIndex)))
    assert.equal(parity.equal, true, 'Reference torus positions, normals, complete oriented connectivity and retained nodes')
}

for (const options of [
    { scale: 1.15, splitAngle: 0.43, firstMeridianPhase: 0.13, reversed: false },
    { scale: 1.7, splitAngle: 1.53, secondMeridianAngle: Math.PI, splitWireFirst: true },
    { scale: 1 },
    { scale: 3.7, reversed: false },
    { scale: 2.4, rotated: true },
    { scale: 1.7, reverseSurfaceReference: true },
    { scale: 2.3, reverseSurfaceReference: true, reversed: false },
    { scale: 1.3, secondMeridianAngle: 1.2, splitAngle: Math.PI, splitWireFirst: true, reversed: false },
    { scale: 2.1, secondMeridianAngle: 1.2, splitAngle: Math.PI, splitWireFirst: true, reversed: false, rotated: true }
]) {
    test(`synthetic split meridian keeps reference positions after ${JSON.stringify(options)}`, async () => {
        const bytes = buildSplitMeridianTorusFixture(options)
        const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.015 * options.scale, angularDeflection: 0.5 }
        const expected = reference.ReadStepFile(bytes, params)
        const actual = await ReadStepFile(bytes, params)
        assert.equal(expected.success, true)
        assert.equal(actual.success, true)
        assert.equal(
            compareReferenceMesh(actual.meshes[0], expected.meshes[0]).equal,
            true,
            'Reference meridian positions, normals, oriented connectivity and retained nodes'
        )
        assert.equal(actual.meshes[0].index.array.length, expected.meshes[0].index.array.length)
        assertReferenceTorusFace(actual.meshes[0], expected.meshes[0], 0)
        assert.deepEqual(facePositionKeys(actual.meshes[0], 0), facePositionKeys(expected.meshes[0], 0))
    })
}
