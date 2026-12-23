import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const height of [1e-12, 0.17, 1.7]) {
    test(`cached B-spline nodes preserve reference rendered normals at support height ${height}`, async () => {
        const reference = await referencePromise
        for (const rotate of [false, true]) {
            for (const reversed of [false, true]) {
                const bytes = buildMultiwireBsplineFixture({ height, holes: [], rotate, reversed })
                for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                    const parameters = { linearUnit }
                    const expected = reference.ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ height, rotate, reversed, linearUnit, comparison }))
                }
            }
        }
    })
}

for (const height of [0.17, 1.7]) {
    test(`registered B-spline XYZ retains its original evaluation UV at height ${height}`, async () => {
        const reference = await referencePromise
        for (const rotate of [false, true]) {
            for (const outer of [[0, 0, 1, 1], [0.13, 0.19, 0.87, 0.83]]) {
                const translation = rotate ? [0, -6, -4] : [-6, -4, 0]
                const bytes = buildMultiwireBsplineFixture({ height, holes: [], rotate, outer, translation })
                for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                    const parameters = { linearUnit }
                    const expected = reference.ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ height, rotate, outer, linearUnit, comparison }))
                }
            }
        }
    })
}
