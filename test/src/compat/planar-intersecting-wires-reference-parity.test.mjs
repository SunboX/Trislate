import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { extractPublicFace, assertReferenceRenderedFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('a circular wire tangent to a line retains the reference split topology across units and offsets', async () => {
    const reference = await referenceFactory()
    for (const [scale, offset] of [
        [1, [0, 0]],
        [25.4, [3.2, -4.6]]
    ]) {
        const points = [
            [0, 0],
            [10, 0],
            [10, 12],
            [0, 12],
            [9, 7],
            [9, 5]
        ].map(([x, y]) => [(x + offset[0]) / scale, (y + offset[1]) / scale, 0])
        const circle = { type: 'circle', center: [(9 + offset[0]) / scale, (6 + offset[1]) / scale, 0], radius: 1 / scale }
        const { bytes } = createPlanarWireFixture(
            points,
            [
                [0, 1, 2, 3],
                [4, 5]
            ],
            {
                edgeCurves: { 4: circle, 5: circle },
                millimetersPerUnit: scale
            }
        )
        const actual = await ReadStepFile(bytes, null)
        const expected = reference.ReadStepFile(bytes, null)
        assert.equal(actual.success, true)
        assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(expected.meshes[0], 0))
    }
})

test('planar line-circle repair preserves rotated tangent and secant curve domains', async () => {
    const reference = await referenceFactory()
    for (const [angle, radius, centerX] of [
        [0.37, 0.6, 9.4],
        [1.17, 1.2, 8.8],
        [0, 1, 9.5],
        [0.49, 1, 9.5],
        [0.93, 1.7, 9.2]
    ]) {
        /**
         * Rotates and translates a point in the test plane.
         * @param {number[]} point Local XY coordinates.
         * @returns {number[]} Transformed point at zero elevation.
         */
        function transform([x, y]) {
            return [x * Math.cos(angle) - y * Math.sin(angle) + 3, y * Math.cos(angle) + x * Math.sin(angle) - 2, 0]
        }
        const points = [
            [0, 0],
            [10, 0],
            [10, 12],
            [0, 12],
            [centerX, 6 + radius],
            [centerX, 6 - radius]
        ].map(transform)
        const circle = { type: 'circle', center: transform([centerX, 6]), radius }
        const { bytes } = createPlanarWireFixture(
            points,
            [
                [0, 1, 2, 3],
                [4, 5]
            ],
            { edgeCurves: { 4: circle, 5: circle } }
        )
        const actual = await ReadStepFile(bytes, null)
        const expected = reference.ReadStepFile(bytes, null)
        assert.equal(actual.success, true)
        try {
            assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(expected.meshes[0], 0))
        } catch (error) {
            error.message = `${JSON.stringify({ angle, radius, centerX })}: ${error.message}`
            throw error
        }
    }
})

test('a crossing planar wire is split into reference faces before meshing', async () => {
    const reference = await referenceFactory()
    for (const offset of [[0, 0], [3.7, -2.1]]) {
        const points = [[-2, -1], [2, 1], [2, -1], [-2, 1]].map(([x, y]) => [x + offset[0], y + offset[1], 0])
        const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3]])
        for (const parameters of [null, { linearUnit: 'inch' }]) {
            const actual = await ReadStepFile(bytes, parameters)
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assert.deepStrictEqual(actual, expected)
        }
    }
})
