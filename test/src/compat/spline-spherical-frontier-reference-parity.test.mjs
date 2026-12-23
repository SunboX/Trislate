import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('spherical frontiers replay rational spline trims without requiring a circular edge type', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const descriptor of [
        { radius: 2.7, axis: [0, 0, 1], sameSense: true },
        { radius: 3.1, axis: [-0.7, 0.3, -0.2], sameSense: false, permutation: [2, 0, 1] }
    ]) {
        for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
            await context.test(JSON.stringify({ descriptor, linearUnit }), async () => {
                const bytes = buildCircularSphericalTrimFixture({ ...descriptor, splineArcs: true })
                const parameters = { linearUnit }
                const comparison = compareReferenceResults(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters), { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})
