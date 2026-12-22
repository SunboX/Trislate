import assert from 'node:assert/strict'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'

/** Extracts positions, normals and oriented triangles from one public face. */
export function extractPublicFace(mesh, faceIndex) {
    const span = mesh.brep_faces[faceIndex]
    const indices = Array.from(mesh.index.array.slice(span.first * 3, (span.last + 1) * 3))
    const vertices = [...new Set(indices)]
    const remap = new Map(vertices.map((vertex, index) => [vertex, index]))
    return {
        positions: vertices.map((vertex) => Array.from(mesh.attributes.position.array.slice(vertex * 3, vertex * 3 + 3))),
        normals: vertices.map((vertex) => Array.from(mesh.attributes.normal.array.slice(vertex * 3, vertex * 3 + 3))),
        indices: indices.map((vertex) => remap.get(vertex))
    }
}

/** Wraps one face for the retained-node graph comparator without merging coincident nodes. */
function publicMesh(face) {
    return {
        attributes: { position: { array: face.positions.flat() }, normal: { array: face.normals.flat() } },
        index: { array: face.indices },
        brep_faces: [{ first: 0, last: face.indices.length / 3 - 1 }]
    }
}

/** Verifies reference node retention, normals and complete oriented connectivity. */
export function assertReferenceRenderedFace(actual, expected, options = {}) {
    assert.equal(actual.positions.length, expected.positions.length)
    assert.equal(actual.indices.length, expected.indices.length)
    const comparison = compareReferenceMesh(publicMesh(actual), publicMesh(expected), { normalTolerance: 1e-7, ...options })
    assert.equal(comparison.equal, true, JSON.stringify(comparison))
}
