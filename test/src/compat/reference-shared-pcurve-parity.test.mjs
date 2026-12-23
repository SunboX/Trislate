import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildMultiFaceFixture } from '../helpers/multi-face-bspline-fixture.mjs'
import { buildSharedVertexFixture } from '../helpers/shared-vertex-bspline-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('disconnected and vertex-connected spline faces retain reference pcurve results', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const buildFixture of [buildMultiFaceFixture, buildSharedVertexFixture]) {
        for (const count of [2, 4, 7]) {
            const bytes = buildFixture(count)
            for (const params of [
                null,
                { linearUnit: 'inch' },
                { linearDeflectionType: 'absolute_value', linearDeflection: 0.04, angularDeflection: 0.6 }
            ]) {
                const expected = reference.ReadStepFile(bytes, params)
                assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
                assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
            }
        }
    }
})
