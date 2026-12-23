import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('planar wire endpoint repairs follow working units and independent face/bound senses', async (context) => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    for (const linearUnit of ['millimeter', 'inch', 'foot']) {
        for (const faceSameSense of [true, false]) {
            for (const boundSameSense of [true, false]) {
                await context.test(JSON.stringify({ linearUnit, faceSameSense, boundSameSense }), async () => {
                    const { bytes } = createPlanarWireFixture(
                        [
                            [0, 0, 0],
                            [4, 0, 0.00002],
                            [4, 3, -0.00004],
                            [0, 3, 0.000005]
                        ],
                        [[0, 1, 2, 3]],
                        { faceSameSense, boundSameSense, lineParameterOffset: 7.3, lineVectorMagnitude: 2.7 }
                    )
                    const parameters = { linearUnit, linearDeflection: 0.035, angularDeflection: 0.37 }
                    const expected = reference.ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    assert.equal(expected.success, true)
                    assert.equal(actual.success, true)
                    assert.equal(compareReferenceResults(actual, expected).equal, true)
                })
            }
        }
    }
})
