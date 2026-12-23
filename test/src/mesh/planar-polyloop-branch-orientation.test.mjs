import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })

for (const faceSameSense of [true, false]) {
    for (const boundSameSense of [true, false]) {
        test(`a faceted split wire keeps its local occurrence order (face=${faceSameSense}, bound=${boundSameSense})`, async () => {
            const scale = 25.4
            const corners = [[0, 0], [3.4, -1], [1, 4], [-4.2, 2], [-1, -3]]
            const points = corners.map(([x, y]) => [(0.83 * x + 0.27 * y + 0.7) / scale, (0.83 * y - 0.27 * x - 4.42) / scale, 0])
            const { bytes } = createPlanarWireFixture(points, [[2, 0, 3, 4, 0, 1]], {
                faceted: true,
                faceSameSense,
                boundSameSense,
                millimetersPerUnit: scale
            })
            const expected = (await reference).ReadStepFile(bytes, null)
            assert.deepEqual(expected.meshes.map((mesh) => mesh.index.array.length), [3, 3])
            assert.deepEqual(await ReadStepFile(bytes, null), expected)
        })
    }
}
