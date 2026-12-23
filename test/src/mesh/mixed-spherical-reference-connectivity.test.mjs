import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildMixedSphericalTrimStep } from '../helpers/mixed-spherical-trim-fixture.mjs'
import { buildPolarSphericalTrimFixture } from '../helpers/polar-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

test('closed mixed spherical trims retain reference ordered triangles for either oriented-edge representation and all units', async () => {
    const reference = await require(REFERENCE_MODULE)()
    for (const reverseCircleEdge of [false, true]) {
        const bytes = buildMixedSphericalTrimStep(reverseCircleEdge)
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            const scale = linearUnit === 'millimeter' ? 1 : linearUnit === 'inch' ? 1 / 25.4 : 1 / 304.8
            const parameters = {
                linearUnit,
                linearDeflectionType: 'absolute_value',
                linearDeflection: 0.03 * scale,
                angularDeflection: 0.5
            }
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            const actualFace = extractFace(actual.meshes[0], 0)
            const expectedFace = extractFace(expected.meshes[0], 0)
            assertReferenceFaceMesh(actualFace, expectedFace)
            // Mesh generation visits the surviving domain elements in allocation order;
            // comparing first-use node identities also retains the ordered triangle stream.
            assert.deepEqual(actualFace.indices, expectedFace.indices, 'Reference ordered domain triangles')
            for (const [index, point] of actualFace.points.entries()) {
                assert.ok(Math.hypot(...point.map((value, axis) => value - expectedFace.points[index][axis])) < 1e-9)
            }
            if (linearUnit === 'millimeter') {
                assert.deepEqual(actualFace.normals.flat().map(Math.fround), expectedFace.normals.flat().map(Math.fround))
            }
        }
    }
})

test('generated spherical pole bridges preserve reference frontier allocation, triangle order and float normals in all units', async () => {
    const reference = await require(REFERENCE_MODULE)()
    for (const [radius, latitude] of [
        [2, -1.15],
        [3.7, -0.87]
    ]) {
        const bytes = buildPolarSphericalTrimFixture({ radius, latitude })
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            const scale = linearUnit === 'millimeter' ? 1 : linearUnit === 'inch' ? 1 / 25.4 : 1 / 304.8
            const parameters = {
                linearUnit,
                linearDeflectionType: 'absolute_value',
                linearDeflection: 0.03 * scale,
                angularDeflection: 0.5
            }
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            const actualFace = extractFace(actual.meshes[0], 0)
            const expectedFace = extractFace(expected.meshes[0], 0)
            assertReferenceFaceMesh(actualFace, expectedFace)
            assert.deepEqual(actualFace.indices, expectedFace.indices, 'Reference ordered domain triangles')
            assert.deepEqual(actualFace.normals.flat().map(Math.fround), expectedFace.normals.flat().map(Math.fround))
        }
    }
})

/**
 * Reindexes a single face using the first occurrence of each vertex.
 * @param {import('../../../src/api/types.mjs').ImportMesh} mesh Serialized result.
 * @param {number} faceIndex Face within the public mesh.
 * @returns {{points: number[][], normals: number[][], indices: number[]}} Independently indexed face.
 */
function extractFace(mesh, faceIndex) {
    const face = mesh.brep_faces[faceIndex]
    const indices = Array.from(mesh.index.array.slice(face.first * 3, (face.last + 1) * 3))
    const nodes = [...new Set(indices)]
    const mapping = new Map(nodes.map((node, index) => [node, index]))
    return {
        points: nodes.map((node) => mesh.attributes.position.array.slice(node * 3, node * 3 + 3)),
        normals: nodes.map((node) => mesh.attributes.normal.array.slice(node * 3, node * 3 + 3)),
        indices: indices.map((node) => mapping.get(node))
    }
}

/**
 * Checks geometry and winding with a one-to-one assignment of coincident pole nodes.
 * @param {ReturnType<typeof extractFace>} actual Generated triangles.
 * @param {ReturnType<typeof extractFace>} expected Independent comparison triangles.
 * @returns {void}
 */
function assertReferenceFaceMesh(actual, expected) {
    assert.equal(actual.points.length, expected.points.length, 'Reference vertex count')
    assert.equal(actual.indices.length, expected.indices.length, 'Reference triangle count')
    const mapping = actual.points.map((point, node) => {
        const candidates = expected.points
            .map((candidate, index) => ({
                index,
                distance: Math.hypot(...point.map((value, axis) => value - candidate[axis])),
                normalDistance: Math.hypot(...actual.normals[node].map((value, axis) => value - expected.normals[index][axis]))
            }))
            .filter((candidate) => candidate.distance < 1e-9)
            .sort((a, b) => a.normalDistance - b.normalDistance)
        assert.ok(candidates.length > 0, 'Reference point coordinates')
        assert.ok(candidates[0].normalDistance < 1e-6, `Reference triangle-fan normal at ${point}: ${actual.normals[node]}`)
        return candidates[0].index
    })
    assert.equal(new Set(mapping).size, expected.points.length, 'Every reference vertex must be retained')
    /**
     * Canonicalizes triangle rotations while preserving winding.
     * @param {number[]} indices Vertex triples.
     * @param {number[]|null} [remap=null] Optional vertex mapping into the comparison mesh.
     * @returns {string[]} Sorted triangle keys.
     */
    const graph = (indices, remap = null) =>
        Array.from({ length: indices.length / 3 }, (_, index) => {
            const triangle = indices.slice(index * 3, index * 3 + 3).map((node) => (remap ? remap[node] : node))
            const first = triangle.indexOf(Math.min(...triangle))
            return [...triangle.slice(first), ...triangle.slice(0, first)].join(',')
        }).sort()
    assert.deepEqual(graph(actual.indices, mapping), graph(expected.indices), 'Reference oriented pole connectivity')
}
