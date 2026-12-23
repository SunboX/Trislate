import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const patches = [
    ['spherical sector', buildCircularSphericalTrimFixture({ splitArc: true })],
    ['rational spherical sector', buildCircularSphericalTrimFixture({ splineArcs: true })],
    ['toroidal rectangle', buildToroidalRectangleFixture({ u0: 5.7, u1: 6.7, v0: 5.9, v1: 7 })]
]

for (const [label, patch] of patches) {
    const source = new TextDecoder().decode(patch)
    const faceId = Number(source.match(/#(\d+)=ADVANCED_FACE/)[1])
    for (const placement of [{}, { permutation: [2, 0, 1], translation: [7, -3, 2] }]) {
        for (const linearUnit of ['millimeter', 'inch', 'meter']) {
            test(`spherical and toroidal node allocation matches reference ${JSON.stringify({ label, placement, linearUnit })}`, async () => {
                const bytes = buildStepFaceSubsetFixture(source, [faceId], placement)
                const actual = await ReadStepFile(bytes, { linearUnit })
                const expected = (await referencePromise).ReadStepFile(bytes, { linearUnit })
                assert.equal(actual.success, true)
                assert.equal(expected.success, true)
                assert.equal(actual.meshes.length, 1)
                assert.equal(expected.meshes.length, 1)
                for (const field of ['position', 'normal']) {
                    assert.deepEqual(
                        Array.from(actual.meshes[0].attributes[field].array),
                        Array.from(expected.meshes[0].attributes[field].array)
                    )
                }
                assert.deepEqual(Array.from(actual.meshes[0].index.array), Array.from(expected.meshes[0].index.array))
            })
        }
    }
}
