import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildExplicitConicalSeamFixture } from '../helpers/explicit-conical-seam-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const angle of [0.37, -0.19]) {
    for (const faceSameSense of [false, true]) {
        for (const boundSameSense of [false, true]) {
            for (const reversedFirst of [false, true]) {
                for (const rotated of [false, true]) {
                    test(`explicit conical seam matches reference buffers: ${angle}, ${faceSameSense}, ${boundSameSense}, ${reversedFirst}, ${rotated}`, async () => {
                        const bytes = buildExplicitConicalSeamFixture({ angle, faceSameSense, boundSameSense, reversedFirst, rotated })
                        const reference = await referencePromise
                        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                            const expected = reference.ReadStepFile(bytes, { linearUnit })
                            assert.equal(expected.success, true)
                            assert.deepEqual(await ReadStepFile(bytes, { linearUnit }), expected, linearUnit)
                        }
                    })
                }
            }
        }
    }
}

for (const angle of [0.37, -0.19]) {
    for (const faceSameSense of [false, true]) {
        for (const boundSameSense of [false, true]) {
            for (const reversedFirst of [false, true]) {
                for (const upperPhase of [0, 1e-13]) {
                    test(`oblique interpolated seam matches reference buffers: ${angle}, ${faceSameSense}, ${boundSameSense}, ${reversedFirst}, ${upperPhase}`, async () => {
                        const tilt = upperPhase === 0 ? [0.372, 0.631] : [0.67, 0.97]
                        const bytes = buildExplicitConicalSeamFixture({ angle, faceSameSense, boundSameSense, reversedFirst, upperPhase, tilt })
                        const reference = await referencePromise
                        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                            const expected = reference.ReadStepFile(bytes, { linearUnit })
                            assert.equal(expected.success, true)
                            assert.deepEqual(await ReadStepFile(bytes, { linearUnit }), expected, linearUnit)
                        }
                    })
                }
            }
        }
    }
}
