import assert from 'node:assert/strict'
import { buildSlottedPlate } from '../helpers/planar-plate-fixtures.mjs'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceFactory = require(REFERENCE_MODULE)

/**
 * Returns oriented triangle-coordinate keys for one exported face, preserving multiplicity.
 * @param {object} mesh Public mesh containing position and triangle buffers.
 * @param {{first:number,last:number}} face Inclusive triangle range.
 * @returns {string[]} Sorted cyclic keys, with reversed triangles kept distinct.
 */
function faceTriangleKeys(mesh, face) {
    const points = mesh.attributes.position.array
    const vertices = []
    for (let index = 0; index < points.length; index += 3) {
        vertices.push(
            points
                .slice(index, index + 3)
                .map((value) => Math.round(value * 1e8))
                .join(',')
        )
    }
    const indices = mesh.index.array
    const triangles = []
    for (let index = face.first * 3; index <= face.last * 3; index += 3) {
        const [a, b, c] = indices.slice(index, index + 3).map((vertex) => vertices[vertex])
        triangles.push([`${a}|${b}|${c}`, `${b}|${c}|${a}`, `${c}|${a}|${b}`].sort()[0])
    }
    return triangles.sort()
}

test('concave planar wires retain reference constrained triangles and winding', async () => {
    const reference = await referenceFactory()
    for (let index = 0; index < 10; index++) {
        const depth = 0.5 + index * 0.5
        for (const faceSameSense of [true, false]) {
            const bytes = buildSlottedPlate(depth, { faceSameSense, boundSameSense: index % 2 === 0, reverseLineCurves: index % 3 === 0 })
            const expected = reference.ReadStepFile(bytes, null)
            const actual = await ReadStepFile(bytes, null)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            const sourceFace = actual.meshes[0].brep_faces[0]
            const computedFace = expected.meshes[0].brep_faces[0]
            assert.equal(sourceFace.last - sourceFace.first + 1, 6)
            assert.deepEqual(
                faceTriangleKeys(actual.meshes[0], sourceFace),
                faceTriangleKeys(expected.meshes[0], computedFace),
                `Slot depth ${depth}, face sense ${faceSameSense}`
            )
        }
    }
})
