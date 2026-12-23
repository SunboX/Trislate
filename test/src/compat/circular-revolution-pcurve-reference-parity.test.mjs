import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildCircularRevolutionTrimFixture } from '../helpers/circular-revolution-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('circular meridians retain reference straight pcurves and range-scaled frontier replay', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const geometry of [
        {},
        { firstU: Math.PI, lastU: Math.PI * 2, firstV: 0, lastV: Math.PI / 2, phase: -0.031 },
        { rotated: true, boundSameSense: false, scale: 2.3, trimBasisEnd: Math.PI * 4 + 1.8 },
        { faceSameSense: false, boundSameSense: false, rotated: true, radius: 3.1, meridianRadius: 0.8, phase: 0.21, firstU: 0.7, lastU: 4.6 }
    ]) {
        const bytes = buildCircularRevolutionTrimFixture(geometry)
        for (const parameters of [
            null,
            { linearUnit: 'inch' },
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.08, angularDeflection: 0.49 }
        ]) {
            await context.test(JSON.stringify({ geometry, parameters }), async () => {
                const comparison = compareReferenceResults(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters))
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})
