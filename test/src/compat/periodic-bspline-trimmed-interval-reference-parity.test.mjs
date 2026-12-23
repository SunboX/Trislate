import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildPeriodicBsplineAnnulusFixture } from '../helpers/periodic-bspline-annulus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const variation of [
    { radius: 3.7, gap: 0.008029, phase: 0.13, rotated: false, seamQuarterTurns: 1 },
    { radius: 8.3, gap: 0.018011, phase: 0.47, rotated: true, seamQuarterTurns: 3 },
    { radius: 0.71, gap: 0.0015407, phase: -2.2, rotated: false, seamQuarterTurns: 0 },
    { radius: 12, gap: 0.02604, phase: 1.9, rotated: true, seamQuarterTurns: 2 }
]) {
    for (const linearUnit of ['millimeter', 'foot']) {
        test(`periodic trimmed B-spline owners match reference across their basis period ${JSON.stringify({...variation, linearUnit })}`, async () => {
            const reference = await referencePromise
            const bytes = buildPeriodicBsplineAnnulusFixture(variation)
            const parameters = {
                linearUnit,
                linearDeflectionType: 'absolute_value',
                linearDeflection: variation.radius * 0.02 * (linearUnit === 'foot' ? 1 / 304.8 : 1),
                angularDeflection: 1
            }
            assert.deepEqual(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters))
        })
    }
}
