import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_DIR, REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('direct cones with rational spline rails follow reference pcurve and splitter behavior', async (context) => {
    const referenceBuild = await referenceFactory({ locateFile: (file) => path.join(REFERENCE_DIR, file) })
    for (const options of [{}, { splitRail: true, angle: 1.7 }, { radius: 6.7, height: 4.2, taper: 0.28, rotated: true, scale: 2.3 }]) {
        const bytes = new TextEncoder().encode(buildLineRevolutionTrimFixture({ ...options, directCone: true, splineRails: true }))
        for (const params of [null, { linearDeflectionType: 'absolute_value', linearDeflection: 0.017, angularDeflection: 0.37 }]) {
            await context.test(JSON.stringify({ options, params }), async () => {
                const reference = referenceBuild.ReadStepFile(bytes, params)
                const actual = await ReadStepFile(bytes, params)
                assert.equal(reference.success, true)
                assert.equal(actual.success, true)
                assert.equal(reference.meshes.length, 1)
                assert.equal(actual.meshes.length, 1)
                assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(reference.meshes[0], 0))
            })
        }
    }
})
