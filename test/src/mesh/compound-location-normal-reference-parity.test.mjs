import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { exportTriangulationNormals } from '../helpers/triangulation-normals.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

test('compound translations preserve reference direction normalization and face reversal', async () => {
    const reference = await referencePromise
    let changedByCompoundForm = 0
    for (const height of [0.17, 0.23, 0.37, 1e-7]) {
        for (const translation of [[0, 0, 0], [17.31, -23.7, 11.9]]) {
            for (const reversed of [false, true]) {
                const matrix = AffineTransform.identity()
                translation.forEach((value, axis) => { matrix[axis][3] = value })
                const points = [[0.13, 0.27, 0.05], [1.17, 0.51, height], [0.87, 1.43, 0.22], [3, 3, 3]]
                const indices = [0, 1, 2]
                const expected = reference.TraceTriangulationLocation({ points, indices, matrix, reversed })
                assert.equal(expected.success, true)
                assert.equal(expected.transformForm, 7, 'The placed shape retains a compound transformation')
                const outputIndices = reversed ? [0, 2, 1] : indices
                const actual = exportTriangulationNormals(expected.points, outputIndices, !reversed, expected.matrix, expected.transformForm)
                assert.deepEqual(actual, expected.exportedNormals)
                const inferred = exportTriangulationNormals(expected.points, outputIndices, !reversed, expected.matrix)
                if (actual.some((normal, index) => normal.some((value, axis) => !Object.is(value, inferred[index][axis])))) {
                    changedByCompoundForm += 1
                }
            }
        }
    }
    assert.ok(changedByCompoundForm > 0, 'Exercise arithmetic that matrix-only translation inference skips')
})
