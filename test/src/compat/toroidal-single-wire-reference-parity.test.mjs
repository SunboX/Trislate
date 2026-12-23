import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const permutation of [[0, 1, 2], [1, 2, 0]]) {
    for (const linearUnit of ['millimeter', 'inch']) {
        test(`regular one-wire torus preserves reference output: ${JSON.stringify({ permutation, linearUnit })}`, async () => {
            const bytes = buildToroidalRectangleFixture({
                major: 2.4,
                minor: 0.4,
                sameSense: true,
                permutation,
                translation: [2, -3, 4],
                phase: 0.37
            })
            const expected = (await referencePromise).ReadStepFile(bytes, { linearUnit })
            const actual = await ReadStepFile(bytes, { linearUnit })
            assert.equal(expected.success, true)
            assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
            assert.deepEqual(actual, expected)
        })
    }
}
