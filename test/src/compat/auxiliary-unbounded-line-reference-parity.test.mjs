import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const [direction, millimetersPerUnit] of [
    [[0, 1, 0], 1],
    [[1, 0, 0], 25.4],
    [[1, 2, 0], 1]
]) {
    test(`unbounded auxiliary lines retain reference open bounds and relative deflection: ${direction}, unit=${millimetersPerUnit}`, async () => {
        const radius = 3.7
        const { bytes } = createPlanarWireFixture(
            [
                [radius, 0, 0],
                [0, radius, 0],
                [0, 0, 0]
            ],
            [[0, 1, 2]],
            {
                millimetersPerUnit,
                edgeCurves: { 0: { type: 'circle', center: [0, 0, 0], radius } },
                auxiliaryCurves: [{ type: 'line', origin: [8.3, -2.1, 0.4], direction, magnitude: 2.3 }]
            }
        )
        const expected = (await referenceReady).ReadStepFile(bytes, null)
        const actual = await ReadStepFile(bytes, null)
        const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
        assert.ok(expected.success && expected.meshes.some((mesh) => mesh.index.array.length > 0))
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
    })
}
