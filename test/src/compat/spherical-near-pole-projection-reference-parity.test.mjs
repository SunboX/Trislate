import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildMixedSphericalTrimStep } from '../helpers/mixed-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('spherical spline projection repairs near-pole free coordinates in working precision', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const descriptor of [
        { radius: 2.3, sphereAxis: [1, 0.01, 0.02], reversed: false, precision: 0.09 },
        { radius: 1.7, sphereAxis: [1, -0.02, 0.015], reversed: true, precision: 0.08 }
    ]) {
        const source = new TextDecoder().decode(buildMixedSphericalTrimStep(descriptor.reversed, descriptor))
            .replace('LENGTH_MEASURE(1.E-7)', `LENGTH_MEASURE(${descriptor.precision})`)
        const bytes = new TextEncoder().encode(source)
        for (const linearUnit of ['millimeter', 'inch', 'foot', 'meter']) {
            await context.test(JSON.stringify({ descriptor, linearUnit }), async () => {
                const parameters = { linearUnit }
                const comparison = compareReferenceResults(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters), { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})
