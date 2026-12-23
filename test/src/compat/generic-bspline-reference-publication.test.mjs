import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('generic B-spline replay publishes reference nodes and oriented graphs across trim structures', async (context) => {
    const reference = await referenceFactory()
    for (const options of [
        { holes: [] },
        { height: 0.9, holes: [[0.21, 0.24, 0.74, 0.67]] },
        { height: 2.3, reversed: true, rotate: true }
    ]) {
        for (const parameters of [
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.4 },
            { linearUnit: 'foot', linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.47 }
        ]) {
            await context.test(JSON.stringify({ options, parameters }), async () => {
                const bytes = buildMultiwireBsplineFixture(options)
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.equal(actual.success, true)
                assert.equal(actual.meshes.length, expected.meshes.length)
                for (let index = 0; index < actual.meshes.length; index += 1) {
                    const comparison = compareReferenceMesh(actual.meshes[index], expected.meshes[index])
                    assert.equal(comparison.equal, true, JSON.stringify(comparison))
                    assert.ok(comparison.attributes.normal.maximumDistance < 1e-7, JSON.stringify(comparison.attributes.normal))
                }
            })
        }
    }
})
