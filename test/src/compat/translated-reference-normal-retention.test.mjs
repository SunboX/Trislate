import { ImportResultWriter } from '../../../src/serialize/result-writer.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const height of [0.17, 0.23, 1e-7, 1e-12]) {
    test(`assembly translations retain reference unit direction components at height ${height}`, async () => {
        const points = [[0.13, 0.27, 0.05], [1.17, 0.27, 0.05], [1.17, 1.43, height], [0.13, 1.43, -height]]
        const indices = [0, 1, 2, 0, 2, 3]
        const expected = (await referencePromise).TraceTriangulationLocation({ matrix: AffineTransform.identity(), points, indices })
        assert.equal(expected.success, true)
        for (const translation of [[0, 0, 0], [3.7, -4.1, 2.9], [-17.3, 23.7, 11.9]]) {
            const matrix = AffineTransform.identity()
            translation.forEach((value, axis) => { matrix[axis][3] = value })
            const mesh = {
                name: 'generated',
                attributes: { position: { array: expected.points.flat() }, normal: { array: expected.normals.flat() } },
                index: { array: indices }, brep_faces: [{ first: 0, last: 1, color: null }]
            }
            const result = ImportResultWriter.write({ roots: [{
                id: 1, name: 'assembly', kind: 'assembly', placement: { transform: { matrix } },
                children: [{ id: 2, name: 'part', kind: 'part', children: [] }]
            }] }, new Map([[2, [mesh]]]))
            assert.equal(result.meshes.length, 1)
            // Identity and translation transforms leave a unit direction unchanged, so
            // a second normalization must not perturb the stored vertex normal.
            assert.deepEqual(result.meshes[0].attributes.normal.array, expected.normals.flat())
        }
    })
}
