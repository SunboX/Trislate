import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Generates two tangent circular wires and an opposite owner of their shared outer line. */
function createSharedSplitFixture(scale, angle, offset) {
    /** Applies a rigid placement before converting the input unit. */
    function transform([x, y, z = 0]) {
        return [(x * Math.cos(angle) - y * Math.sin(angle) + offset[0]) / scale,
            (y * Math.cos(angle) + x * Math.sin(angle) + offset[1]) / scale, z / scale]
    }
    const points = [[0, 0], [10, 0], [10, 12], [0, 12], [9, 5], [9, 3], [9, 9], [9, 7]].map(transform)
    const first = { type: 'circle', center: transform([9, 4]), radius: 1 / scale }
    const second = { type: 'circle', center: transform([9, 8]), radius: 1 / scale }
    return createPlanarWireFixture(points, [[0, 1, 2, 3], [4, 5], [6, 7]], {
        edgeCurves: { 4: first, 5: first, 6: second, 7: second },
        millimetersPerUnit: scale,
        sharedEdgeCompanion: { loopIndex: 0, edgeIndex: 1, offset: [0, 0, 4 / scale] }
    }).bytes
}

test('opposite owners retain reference replacement-child allocation and ordered triangles', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const [scale, angle, offset] of [[1, 0, [0, 0]], [25.4, 0.37, [2.3, -5.1]], [1, 1.17, [-3.1, 4.7]]]) {
        const bytes = createSharedSplitFixture(scale, angle, offset)
        for (const linearUnit of ['millimeter', 'foot']) {
            const parameters = { linearUnit }
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(actual, expected)
            assert.equal(comparison.equal, true, JSON.stringify({ scale, angle, linearUnit, comparison }))
            for (const mesh of comparison.meshes) {
                assert.equal(mesh.triangleOrder.equal, true, JSON.stringify({ scale, angle, linearUnit, mesh }))
            }
        }
    }
})
