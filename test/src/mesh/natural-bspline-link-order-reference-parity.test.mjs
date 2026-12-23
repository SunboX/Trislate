import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildNaturalBsplineSurfaceFixture } from '../helpers/natural-bspline-surface-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const closedAxis of [null, 0, 1]) {
    for (const [scale, moved] of [
        [1, false],
        [3.7, true]
    ]) {
        for (const deflection of [0.008, 0.03]) {
            test(`natural B-spline edge storage preserves reference triangle and normal order: ${closedAxis}, ${scale}, ${moved}, ${deflection}`, async () => {
                const bytes = buildNaturalBsplineSurfaceFixture(scale, moved, closedAxis)
                for (const [linearUnit, unitScale] of [
                    ['millimeter', 1],
                    ['inch', 1 / 25.4],
                    ['foot', 1 / 304.8]
                ]) {
                    const parameters = {
                        linearUnit,
                        linearDeflectionType: 'absolute_value',
                        linearDeflection: deflection * scale * unitScale,
                        angularDeflection: 0.5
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
