import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('revolution trim splitting follows source parameterization across rail subdivision, taper and scale', async (context) => {
    const referenceBuild = await referenceFactory({ locateFile: (file) => path.join(REFERENCE_DIR, file) })
    for (const options of [
        {},
        { splitRail: true, angle: 1.7 },
        { radius: 6.7, height: 4.2, taper: 0.28, rotated: true, scale: 2.3 },
        { radius: 3.7, height: 1.9, taper: -0.14, lineMeridians: true },
        { radius: 5.3, height: 3.1, taper: 0.23, lineMeridians: true, splitRail: true, rotated: true, scale: 1.7 },
        { radius: 2.9, height: 1.3, taper: -0.19, lineMeridians: true, startAngle: Math.PI, angle: Math.PI },
        // Whole-pcurve period placement must precede endpoint healing when a meridian
        // projects onto zero while its circular rail ends on the equivalent 2pi branch.
        { radius: 3.8, height: 1.7, taper: -0.08, startAngle: Math.PI, angle: Math.PI },
        { radius: 5.1, height: 3.4, taper: 0.19, startAngle: Math.PI, angle: Math.PI, splitRail: true, rotated: true, scale: 1.6 }
    ]) {
        const bytes = new TextEncoder().encode(buildLineRevolutionTrimFixture(options))
        for (const params of [
            null,
            { linearUnit: 'inch' },
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.017, angularDeflection: 0.37 }
        ]) {
            await context.test(JSON.stringify({ options, params }), async () => {
                const reference = referenceBuild.ReadStepFile(bytes, params)
                const actual = await ReadStepFile(bytes, params)
                assert.equal(reference.success, true)
                assert.equal(actual.success, true)
                assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(reference.meshes[0], 0))
            })
        }
    }
})
