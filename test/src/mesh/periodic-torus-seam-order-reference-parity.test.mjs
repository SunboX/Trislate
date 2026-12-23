import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPeriodicLatitudeBandFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const reverseLowerCurve of [false, true]) {
    for (const reverseUpperCurve of [false, true]) {
        // The latter two cuts give patch periods respectively above and below 2*pi
        // after subtracting the independently rounded rectangular support bounds.
        for (const seam of [0.37, 1.13, 3.71, 4.31]) {
            for (const [lower, upper] of [
                [-0.4, 0.5],
                [0, Math.PI]
            ]) {
                for (const lowerFirst of [false, true]) {
                    const variation = { seam, lower, upper, lowerFirst, reverseLowerCurve, reverseUpperCurve }
                    test(`periodic torus curve and seam order matches reference: ${JSON.stringify(variation)}`, async () => {
                        const bytes = buildPeriodicLatitudeBandFixture(variation)
                        for (const [linearUnit, scale] of [
                            ['millimeter', 1],
                            ['inch', 1 / 25.4],
                            ['foot', 1 / 304.8]
                        ]) {
                            const parameters = {
                                linearUnit,
                                linearDeflectionType: 'absolute_value',
                                linearDeflection: 0.02 * scale,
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
    }
}
