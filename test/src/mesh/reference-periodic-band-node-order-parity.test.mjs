import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { buildPeriodicLatitudeBandFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

/**
 * Compares every public mesh buffer, including signed zero.
 * @param {Uint8Array} bytes STEP input.
 * @param {object} params Import parameters.
 * @returns {Promise<void>} Reference comparison completion.
 */
async function assertReferenceBuffers(bytes, params) {
    const actual = await ReadStepFile(bytes, params)
    const expected = (await referencePromise).ReadStepFile(bytes, params)
    assert.equal(actual.success, true)
    assert.equal(expected.success, true)
    assert.equal(actual.meshes.length, 1)
    assert.equal(expected.meshes.length, 1)
    for (const field of ['position', 'normal']) {
        assert.deepEqual(Array.from(actual.meshes[0].attributes[field].array), Array.from(expected.meshes[0].attributes[field].array))
    }
    assert.deepEqual(Array.from(actual.meshes[0].index.array), Array.from(expected.meshes[0].index.array))
}

for (const scale of [0.7, 1.3]) {
    for (const reverseBounds of [false, true]) {
        for (const permutation of [[0, 1, 2], [1, 2, 0]]) {
            for (const [linearUnit, unitScale] of [['millimeter', 1], ['inch', 1 / 25.4], ['foot', 1 / 304.8]]) {
                test(`periodic B-spline band node order matches reference ${JSON.stringify({ scale, reverseBounds, permutation, linearUnit })}`, async () => {
                    await assertReferenceBuffers(buildPeriodicBsplineCircleBandFixture({ scale, reverseBounds, permutation }), {
                        linearUnit,
                        linearDeflectionType: 'absolute_value',
                        linearDeflection: scale * 0.02 * unitScale,
                        angularDeflection: 0.37
                    })
                })
            }
        }
    }
}

for (const options of [
    {},
    { seam: 0 },
    { seam: 4 },
    { lower: -0.2, upper: 0.65 },
    { lower: 0.2, upper: 1.8 },
    { major: 5, minor: 1.4, lowerFirst: true }
]) {
    for (const linearDeflection of [0.03, 0.012]) {
        test(`toroidal latitude band node order matches reference ${JSON.stringify({ options, linearDeflection })}`, async () => {
            await assertReferenceBuffers(buildPeriodicLatitudeBandFixture(options), {
                linearDeflectionType: 'absolute_value',
                linearDeflection,
                angularDeflection: linearDeflection === 0.03 ? 0.5 : 0.35
            })
        })
    }
}
