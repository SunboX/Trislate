import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const variation of [
    { radius: 2.3, latitude: 0.31 },
    { radius: 1.9, latitude: 0, sameSense: false, singleEdge: true, translation: [0, 0, 3.1] },
    { radius: 1.4, latitude: -0.29, singleEdge: true, translation: [0, 0, 2.1] },
    { radius: 1.7, latitude: -0.47, permutation: [2, 0, 1], translation: [-4.7, 2.1, 0] }
]) {
    test(`circular spherical seam retains reference topology and strict rendering ${JSON.stringify(variation)}`, async () => {
        const reference = await referencePromise
        for (const phase of [0, 0.23]) {
            const bytes = buildClosedSphericalCircleFixture({ ...variation, phase })
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                for (const angularDeflection of [0.5, 0.37]) {
                const parameters = { linearUnit, angularDeflection }
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify({ phase, parameters, comparison }))
                }
            }
        }
    })
}
