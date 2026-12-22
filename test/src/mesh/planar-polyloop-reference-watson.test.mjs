import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import assert from 'node:assert/strict'
import { buildSlottedPlate, resolvePlate } from '../helpers/planar-plate-fixtures.mjs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

/**
 * Returns cyclic oriented triangle coordinate keys in exported working units.
 * @param {number[][]} positions XYZ values in document coordinates.
 * @param {number[]} indices Vertex triples in winding order.
 * @param {number} [scale=1] Working length units per document unit.
 * @returns {string[]} Sorted triangle keys preserving orientation and duplicates.
 */
function triangleKeys(positions, indices, scale = 1) {
    const points = positions.map((point) => point.map((coordinate) => Math.round(coordinate * scale * 1e8)).join(','))
    const keys = []
    for (let offset = 0; offset < indices.length; offset += 3) {
        const [a, b, c] = indices.slice(offset, offset + 3).map((index) => points[index])
        keys.push([`${a}|${b}|${c}`, `${b}|${c}|${a}`, `${c}|${a}|${b}`].sort()[0])
    }
    return keys.sort()
}

test('faceted line-only planar wires use reference stored-edge Watson connectivity', async () => {
    const reference = await referenceFactory({ print: () => {}, printErr: () => {} })
    for (const [depth, options] of [
        [1.75, {}],
        [2.5, { faceSameSense: false }],
        [4.25, { boundSameSense: false }],
        [5.1, { millimetersPerUnit: 25.4, lengthUnitName: 'INCH' }]
    ]) {
        const bytes = buildSlottedPlate(depth, { ...options, faceted: true })
        const expected = reference.ReadStepFile(bytes, null)
        const { linked, semantic } = resolvePlate(bytes)
        const { faces, settings } = getRootFaces(linked, semantic)
        assert.equal(expected.success, true)
        const mesh = expected.meshes[0]
        assert.equal(mesh.brep_faces.length, 1)
        assert.equal(mesh.index.array.length / 3, 6)
        assert.ok(faces[0].bounds[0].edges.every((edge) => edge.sourceCurveType === 'POLY_LOOP'))
        const positions = Array.from({ length: mesh.attributes.position.array.length / 3 }, (_, index) =>
            mesh.attributes.position.array.slice(index * 3, index * 3 + 3)
        )
        for (let index = 0; index < mesh.brep_faces.length; index += 1) {
            const actual = SurfaceSampler.sample(faces[index], settings)
            const face = mesh.brep_faces[index]
            const indices = mesh.index.array.slice(face.first * 3, (face.last + 1) * 3)
            assert.deepEqual(
                triangleKeys(actual.positions, actual.indices, settings.lengthUnitScale),
                triangleKeys(positions, indices),
                `Face ${index} complete oriented graph`
            )
        }
    }
})
