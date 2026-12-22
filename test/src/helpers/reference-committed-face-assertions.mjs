import { assertReferenceRenderedFace } from './reference-rendered-face-parity.mjs'
import { importSelectedReferenceRenderedFaces } from './selected-reference-rendered-faces.mjs'

/**
 * Compares committed reference face nodes, normals and ordered triangles for all placed occurrences.
 * @param {string} fixturePath Repo-owned complete STEP model.
 * @param {number[]} faceIds Source topology faces to compare.
 * @returns {Promise<void>} Resolves after every selected reference/public face agrees.
 */
export async function assertReferenceCommittedFaces(fixturePath, faceIds) {
    const faces = await importSelectedReferenceRenderedFaces(fixturePath, faceIds)
    for (const instances of faces.values()) {
        for (const { actual, expected } of instances) assertReferenceRenderedFace(actual, expected, { strictRender: true })
    }
}
