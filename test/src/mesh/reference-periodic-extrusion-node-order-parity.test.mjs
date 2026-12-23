import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const circle of [false, true]) {
    for (const seam of [0, 0.73]) {
        for (const closedCompanion of [false, true]) {
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                test(`periodic extrusion node allocation matches reference ${JSON.stringify({ circle, seam, closedCompanion, linearUnit })}`, async () => {
                    const bytes = buildPeriodicNotchedExtrusionFixture({ circle, seam, closedCompanion })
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
}
