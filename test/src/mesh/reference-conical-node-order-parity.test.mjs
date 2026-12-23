import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const geometries = [{}, { splitRail: true, angle: 1.7 }, { radius: 6.7, height: 4.2, taper: 0.28, rotated: true, scale: 2.3 }]
const budgets = [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.017, angularDeflection: 0.37 }]

for (const geometry of geometries) {
    for (const params of budgets) {
        test(`conical frontier and interior node allocation match reference ${JSON.stringify({ geometry, params })}`, async () => {
            const bytes = new TextEncoder().encode(buildLineRevolutionTrimFixture({ ...geometry, directCone: true, lineMeridians: true }))
            const actual = await ReadStepFile(bytes, params)
            const expected = (await referencePromise).ReadStepFile(bytes, params)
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
