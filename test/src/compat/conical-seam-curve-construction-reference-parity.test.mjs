import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const upperFirst of [false, true]) {
    for (const radius of [0.00007, 0.43]) {
        for (const faceSameSense of [false, true]) {
            for (const rotated of [false, true]) {
                test(`conical seam curves retain the first reference stored representation: ${upperFirst}, ${radius}, ${faceSameSense}, ${rotated}`, async () => {
                    const reference = await referencePromise
                    const bytes = buildConicalLatitudeFixture({
                        radius, faceSameSense, rotated, upperFirst, angle: 0.81, height: 2.3, phase: 0, upperPhase: 0, origin: [0, 0, 0]
                    })
                    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                        const parameters = { linearUnit }
                        const actual = await ReadStepFile(bytes, parameters)
                        const expected = reference.ReadStepFile(bytes, parameters)
                        const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                        assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
                    }
                })
            }
        }
    }
}
