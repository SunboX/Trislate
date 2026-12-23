import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('spline-meridian revolutions preserve reference topology across curvature, placement and working units', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const geometry of [
        { splineBasis: true, meridianRadialOffset: 0.4 },
        { splineBasis: true, meridianRadialOffset: -0.3, startAngle: Math.PI, angle: Math.PI },
        { splineBasis: true, meridianRadialOffset: 0.12, startAngle: 0.27, angle: 2.8, rotated: true },
        { splineBasis: true, meridianRadialOffset: 0.5, radius: 2.7, height: 1.3, taper: 0.21, rotated: true, scale: 1.7 }
    ]) {
        const bytes = new TextEncoder().encode(buildLineRevolutionTrimFixture(geometry))
        for (const linearUnit of ['inch', 'millimeter']) {
            const parameters = {
                linearUnit,
                linearDeflectionType: 'absolute_value',
                linearDeflection: linearUnit === 'inch' ? 0.003 : 0.0762
            }
            await context.test(JSON.stringify({ geometry, linearUnit }), async () => {
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.deepStrictEqual(actual, expected)
            })
        }
    }
})
