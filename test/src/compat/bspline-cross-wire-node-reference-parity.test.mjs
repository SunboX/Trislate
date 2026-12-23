import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { assertReferenceRenderedFace, extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)
let referencePromise

for (const [epsilon, height, rotate] of [
    [1e-9, 1.7, false],
    [1e-8, 2.4, false],
    [1e-7, 1.2, true]
]) {
    test(`B-spline wires share reference frontier identities at corner separation ${epsilon}`, async () => {
        const bytes = buildMultiwireBsplineFixture({ height, rotate, holes: [[epsilon, epsilon, 0.38, 0.64]] })
        referencePromise ??= referenceFactory()
        const reference = await referencePromise
        for (const lengthUnit of ['millimeter', 'inch', 'foot']) {
            const parameters = { lengthUnit }
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(actual.success, true)
            assert.equal(actual.meshes[0].attributes.position.array.length, expected.meshes[0].attributes.position.array.length)
            assertReferenceRenderedFace(extractPublicFace(actual.meshes[0], 0), extractPublicFace(expected.meshes[0], 0))
        }
    })
}
