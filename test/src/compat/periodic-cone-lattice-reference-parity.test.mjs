import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('periodic cones retain reference seam amplification, lattice nodes, normals and oriented triangles', async (context) => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
    for (const descriptor of [
        { height: 0.84, angle: Math.PI / 4, phase: Math.atan(0.5) },
        { height: 3.1, angle: 0.37, phase: 0.23 },
        { height: 12.7, angle: 0.21, phase: 1.31, rotated: true }
    ]) {
        for (const parameters of [
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.035, angularDeflection: 0.41 },
            { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.001, angularDeflection: 0.29 },
            { linearUnit: 'centimeter' },
            { linearUnit: 'foot' },
            { linearUnit: 'meter' }
        ]) {
            await context.test(JSON.stringify({ descriptor, parameters }), async () => {
                const bytes = buildConicalLatitudeFixture(descriptor)
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reference.ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})
