import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('planar healing preserves oriented line ranges and projected adaptors in working units', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const reverseLineCurves of [false, true]) {
        for (const height of [0, 0.001]) {
            const points = [
                [0, 0, 0],
                [8, 0, height],
                [8, 6, 0],
                [0, 6, height],
                [2, 1, 0],
                [6, 5, height],
                [2, 5, 0],
                [6, 1, height]
            ]
            const { bytes } = createPlanarWireFixture(
                points,
                [
                    [0, 1, 2, 3],
                    [4, 7, 5, 6]
                ],
                { reverseLineCurves }
            )
            for (const linearUnit of ['millimeter', 'inch']) {
                const parameters = { linearUnit }
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.equal(actual.success, true)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
                assert.equal(comparison.equal, true, JSON.stringify({ reverseLineCurves, height, linearUnit, comparison }))
            }
        }
    }
})
