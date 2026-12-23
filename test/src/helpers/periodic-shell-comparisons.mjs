import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from './reference-rendered-face-parity.mjs'
import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

const reader = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Places an entire synthetic shell without duplicating any shared STEP edge or vertex.
 * @param {Uint8Array} model Generated STEP file with a single open shell.
 * @yields {{bytes: Uint8Array, parameters: object|null, placement: object}} Both placements in default, absolute and inch settings.
 */
export function* shellImportCases(model) {
    const source = new TextDecoder().decode(model)
    const faces = Array.from(source.matchAll(/#(\d+)=ADVANCED_FACE/g), (match) => Number(match[1]))
    assert.ok(faces.length > 1)
    for (const placement of [{}, { permutation: [1, 2, 0], translation: [3.7, -2.1, 0.9] }]) {
        const bytes = buildStepFaceSubsetFixture(source, faces, placement, { lengthPrecision: 1e-6 })
        for (const parameters of [
            null,
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
            { linearUnit: 'inch' }
        ]) {
            yield { bytes, parameters, placement }
        }
    }
}

/**
 * Checks the full public result, including unused vertices, and the oriented graph of every face.
 * @param {{bytes: Uint8Array, parameters: object|null, placement: object}} variant A generated shell and its import settings.
 * @param {number} faceCount Number of independently bounded surfaces in the test shell.
 * @param {object} [options] Optional mesh job observer for inspecting transferred topology.
 * @returns {Promise<ReturnType<typeof extractPublicFace>[]>} Checked faces with local triangle indices.
 */
export async function compareShellFaces({ bytes, parameters, placement }, faceCount, options) {
    const expected = (await reader).ReadStepFile(bytes, parameters)
    const actual = await ReadStepFile(bytes, parameters, options)
    assert.equal(expected.success, true)
    assert.equal(actual.success, true)
    assert.equal(expected.meshes.length, 1)
    assert.equal(expected.meshes[0].brep_faces.length, faceCount)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
    assert.equal(comparison.equal, true, JSON.stringify({ placement, parameters, comparison }))
    return expected.meshes[0].brep_faces.map((_, index) => {
        const face = extractPublicFace(actual.meshes[0], index)
        assert.ok(face.indices.length > 0, `Missing triangles on face ${index}`)
        assertReferenceRenderedFace(face, extractPublicFace(expected.meshes[0], index), { strictRender: true })
        return face
    })
}

/**
 * Finds the boundary links of a triangulated face. Interior links have two incident triangles.
 * @param {number[]} indices Local vertex indices, grouped in triples.
 * @returns {number[][]} Undirected boundary links as vertex pairs.
 */
export function boundaryLinks(indices) {
    const edges = new Map()
    for (let index = 0; index < indices.length; index += 3) {
        for (let corner = 0; corner < 3; corner += 1) {
            const a = indices[index + corner]
            const b = indices[index + (corner + 1) % 3]
            const key = `${Math.min(a, b)}/${Math.max(a, b)}`
            if (edges.has(key)) {
                edges.delete(key)
            } else {
                edges.set(key, [a, b])
            }
        }
    }
    return [...edges.values()]
}

/**
 * Checks the shared polygon segment by segment. Both copies of the unwrapped seam endpoint
 * must map to a single cap vertex, with one adjacent segment on each side.
 * @param {ReturnType<typeof extractPublicFace>} side The periodic face.
 * @param {ReturnType<typeof extractPublicFace>} cap A planar cap with a single closed wire.
 * @returns {void}
 */
export function assertSharedRail(side, cap) {
    const links = boundaryLinks(side.indices)
    const nodes = cap.positions.map((point) => {
        const matches = []
        for (const [index, candidate] of side.positions.entries()) {
            if (Math.hypot(candidate[0] - point[0], candidate[1] - point[1], candidate[2] - point[2]) < 1e-9) {
                matches.push(index)
            }
        }
        return matches
    })
    assert.equal(nodes.filter((group) => group.length === 2).length, 1)
    assert.ok(nodes.every((group) => group.length === 1 || group.length === 2))
    const used = new Set()
    for (const [a, b] of boundaryLinks(cap.indices)) {
        const link = links.find(([i, j]) =>
            (nodes[a].includes(i) && nodes[b].includes(j)) || (nodes[a].includes(j) && nodes[b].includes(i))
        )
        assert.ok(link, `Missing shared boundary link ${a}–${b}`)
        used.add(link[0])
        used.add(link[1])
    }
    assert.equal(used.size, cap.positions.length + 1)
}
