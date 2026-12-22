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

test('normal export preserves reference accumulation, transform and face reversal including zero signs', async () => {
    const reference = await referencePromise
    for (const points of [
        [
            [0, 0, 0],
            [1, 0, 0],
            [0, 1, 0],
            [3, 3, 3]
        ],
        [
            [0.13, 0.27, 0.05],
            [1.17, 0.27, 0.05],
            [0.13, 1.43, 0.22],
            [3, 3, 3]
        ]
    ]) {
        for (const matrix of [
            AffineTransform.identity(),
            [
                [1, 0, 0, 3],
                [0, 0, -1, 5],
                [0, 1, 0, 7],
                [0, 0, 0, 1]
            ]
        ]) {
            for (const reversed of [false, true]) {
                const storedIndices = [0, 1, 2]
                const expected = reference.TraceTriangulationLocation({ matrix, points, indices: storedIndices, reversed })
                assert.equal(expected.success, true)
                const outputIndices = reversed ? [0, 2, 1] : storedIndices
                const actual = exportTriangulationNormals(expected.points, outputIndices, !reversed, expected.matrix)
                // deepStrictEqual distinguishes both signed zeros and every raw double.
                assert.deepEqual(actual, expected.exportedNormals)
            }
        }
    }
})
