import test from 'node:test'
import assert from 'node:assert/strict'
import { compareGeneratedSurface } from './surface-mesh-comparison.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'

/**
 * Collects the GPU-visible position, normal and triangle data for a serialized face.
 *
 * @param {object} mesh Importer mesh.
 * @param {object} face Serialized face range.
 * @returns {{vertices: Map<string, number[]>, triangles: string[]}} Face geometry keyed by position.
 */
function collectFaceGeometry(mesh, face) {
    const vertices = new Map()
    const triangles = []
    for (let offset = face.first * 3; offset < (face.last + 1) * 3; offset += 3) {
        const triangle = []
        for (let corner = 0; corner < 3; corner += 1) {
            const vertexOffset = mesh.index.array[offset + corner] * 3
            const key = Array.from(mesh.attributes.position.array.slice(vertexOffset, vertexOffset + 3), Math.fround).join(',')
            vertices.set(key, Array.from(mesh.attributes.normal.array.slice(vertexOffset, vertexOffset + 3), Math.fround))
            triangle.push(key)
        }
        triangles.push(triangle.sort().join('|'))
    }
    return { vertices, triangles: triangles.sort() }
}

test('split spherical arcs share cylinder boundary positions and retain shaded normals', async () => {
    const bytes = buildSharedSphereCylinderFixture({ radius: 2.2, firstAngle: -0.28, splitArc: true })
    const { actual, expected } = await compareGeneratedSurface(bytes)
    let comparedVertices = 0
    let comparedCurvedVertices = 0
    for (let meshIndex = 0; meshIndex < actual.meshes.length; meshIndex += 1) {
        const actualMesh = actual.meshes[meshIndex]
        const expectedMesh = expected.meshes[meshIndex]
        for (let faceIndex = 0; faceIndex < actualMesh.brep_faces.length; faceIndex += 1) {
            const actualFace = collectFaceGeometry(actualMesh, actualMesh.brep_faces[faceIndex])
            const expectedFace = collectFaceGeometry(expectedMesh, expectedMesh.brep_faces[faceIndex])
            assert.deepEqual(actualFace.triangles, expectedFace.triangles)
            const distinctNormals = new Set(
                [...expectedFace.vertices.values()].map((normal) => normal.map((value) => value.toFixed(4)).join(','))
            )
            const curved = distinctNormals.size > 1
            for (const [position, normal] of actualFace.vertices) {
                const expectedNormal = expectedFace.vertices.get(position)
                const delta = Math.hypot(...normal.map((value, axis) => value - expectedNormal[axis]))
                assert.ok(delta < 1e-6, `Face ${faceIndex}, position ${position}: normal delta ${delta}`)
                comparedVertices += 1
                comparedCurvedVertices += curved ? 1 : 0
            }
        }
    }
    assert.ok(comparedVertices > 500, 'The regression must exercise a substantial matching reference triangle graph')
    assert.ok(comparedCurvedVertices > 400, 'The regression must cover curved shading, including boundary normals')
})
