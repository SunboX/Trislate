import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const height of [0.006, 0.013]) {
    test(`bounded planar line projection preserves reference parameter speed and ordered triangles at offset ${height}`, async () => {
        const reference = await referencePromise
        for (const faceSameSense of [true, false]) {
            // Lines slightly inclined to the plane preserve their 3D parameters using a
            // degree-one spline rather than a normalized 2D line parameterization.
            const { bytes } = createPlanarWireFixture(
                [[0, 0, 0], [3, 0, height], [3, 2, 0], [0, 2, 0]],
                [[0, 1, 2, 3]],
                { faceSameSense, lineParameterOffset: 4.2 }
            )
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                const parameters = { linearUnit }
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reference.ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected)
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
                const sourceFace = extractPublicFace(actual.meshes[0], 0)
                const computedFace = extractPublicFace(expected.meshes[0], 0)
                assert.deepEqual(sourceFace.indices, computedFace.indices, 'Reference ordered triangle stream')
                for (const [node, point] of sourceFace.positions.entries()) {
                    assert.ok(Math.hypot(...point.map((value, axis) => value - computedFace.positions[node][axis])) < 1e-12)
                    for (let axis = 0; axis < 3; axis += 1) {
                        assert.ok(
                            Math.fround(sourceFace.normals[node][axis]) === Math.fround(computedFace.normals[node][axis]),
                            'Reference Float32 normal component'
                        )
                    }
                }
            }
        }
    })
}
