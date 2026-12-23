import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

for (const [count, phase, scale, skew] of [
    [7, 0.23, 1, 0.4],
    [11, 0.71, 25.4, 0],
    [16, 0, 1, 0]
]) {
    test(`faceted multiwire reference allocation and graph for ${count} polygon sides in unit scale ${scale}`, async () => {
        const points = [
            [-10, -15, 0],
            [10, -15, 0],
            [10 + skew, 15, 0],
            [-10, 15, 0]
        ]
        const hole = Array.from({ length: count }, (unused, index) => {
            const angle = phase - (index * Math.PI * 2) / count
            points.push([5.9 * Math.cos(angle), 5.9 * Math.sin(angle), 0])
            return points.length - 1
        })
        const { bytes } = createPlanarWireFixture(
            points.map((point) => point.map((value) => value / scale)),
            [[0, 1, 2, 3], hole],
            {
                faceted: true,
                millimetersPerUnit: scale
            }
        )
        const reference = await referenceFactory()
        for (const lengthUnit of ['millimeter', 'inch', 'foot']) {
            const parameters = { lengthUnit }
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(expected.meshes[0], 0))
        }
    })
}
