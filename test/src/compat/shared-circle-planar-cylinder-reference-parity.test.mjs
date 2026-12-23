import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSharedCirclePlanarCylinderFixture } from '../helpers/shared-circle-planar-cylinder-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const scale of [0.7, 2.1]) {
    for (const parameters of [null, { angularDeflection: 0.37 }, { linearUnit: 'foot' }]) {
        test(`planar and cylindrical owners share reference circular samples: ${JSON.stringify({ scale, parameters })}`, async () => {
            const bytes = buildSharedCirclePlanarCylinderFixture(scale)
            const actual = await ReadStepFile(bytes, parameters)
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assert.deepStrictEqual(actual, expected)
        })
    }
}
