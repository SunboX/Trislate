import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const scale of [0.7, 1.3]) {
    for (const reverseBounds of [false, true]) {
        for (const permutation of [[0, 1, 2], [1, 2, 0]]) {
            test(`periodic NURBS circle bands retain reference physical pcurves: ${scale}, ${reverseBounds}, ${permutation}`, async () => {
                const bytes = buildPeriodicBsplineCircleBandFixture({ scale, reverseBounds, permutation })
                for (const [linearUnit, unitScale] of [['millimeter', 1], ['inch', 1 / 25.4], ['foot', 1 / 304.8]]) {
                    const parameters = {
                        linearUnit,
                        linearDeflectionType: 'absolute_value',
                        linearDeflection: scale * 0.02 * unitScale,
                        angularDeflection: 0.37
                    }
                    const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
                }
            })
        }
    }
}
