import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPolarSphericalTrimFixture } from '../helpers/polar-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('a spherical degenerate edge precedes its following curve at every cyclic wire origin', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const radius of [1.3, 2.4]) {
        for (const latitude of [-1.15, -0.63]) {
            for (const wireRotation of [0, 1, 2]) {
                const bytes = buildPolarSphericalTrimFixture({ radius, latitude, wireRotation })
                for (const linearUnit of ['millimeter', 'foot']) {
                    const parameters = { linearUnit }
                    const expected = reference.ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ radius, latitude, wireRotation, linearUnit, comparison }))
                }
            }
        }
    }
})
