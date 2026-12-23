import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const descriptor of [
    { scale: 0.8, reverseBounds: false, permutation: [0, 1, 2] },
    { scale: 1.6, reverseBounds: true, permutation: [1, 2, 0] }
]) {
    test(`periodic spline rails compose exact reference iso seams: ${JSON.stringify(descriptor)}`, async (t) => {
        const bytes = buildPeriodicBsplineCircleBandFixture({ ...descriptor, splineRails: true })
        for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
            await t.test(linearUnit, async () => {
                const parameters = { linearUnit, angularDeflection: 0.37 }
                const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.ok(expected.meshes[0].index.array.length > 0)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    })
}

test('periodic spline seam cuts replace every shared planar owner', async (t) => {
    for (const descriptor of [
        { scale: 0.7, railQuarterTurns: [0, 1], reverseBounds: false, permutation: [0, 1, 2] },
        { scale: 2.3, railQuarterTurns: [2, 0], reverseBounds: true, permutation: [2, 0, 1] }
    ]) {
        await t.test(JSON.stringify(descriptor), async () => {
            const bytes = buildPeriodicBsplineCircleBandFixture({ ...descriptor, splineRails: true, planarCaps: true })
            const parameters = { angularDeflection: 0.37 }
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true })
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
        })
    }
})
