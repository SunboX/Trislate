import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const knot of [0.5, 0.35]) {
    test(`a trimmed B-spline knot at ${knot} retains reference repeated range-node insertion and triangle order`, async () => {
        const bytes = buildMultiwireBsplineFixture({
            height: 1.7,
            holes: [],
            outer: [0.08, knot - 0.13, 0.92, knot + 0.14],
            vInteriorKnot: knot
        })
        const reference = await referencePromise
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            const scale = linearUnit === 'millimeter' ? 1 : linearUnit === 'inch' ? 1 / 25.4 : 1 / 304.8
            const parameters = {
                linearUnit,
                linearDeflectionType: 'absolute_value',
                linearDeflection: 0.03 * scale,
                angularDeflection: 0.5
            }
            const actual = await ReadStepFile(bytes, parameters)
            const expected = reference.ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(actual, expected)
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
            const actualFace = extractPublicFace(actual.meshes[0], 0)
            const expectedFace = extractPublicFace(expected.meshes[0], 0)
            assert.deepEqual(actualFace.indices, expectedFace.indices, 'Reference ordered domain triangles')
            assert.deepEqual(actualFace.normals.flat().map(Math.fround), expectedFace.normals.flat().map(Math.fround))
        }
    })
}
