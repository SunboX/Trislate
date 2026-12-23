import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { assertReferenceFaceGraph } from '../helpers/reference-oriented-face-graph.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('reference shell repair publishes coherent face winding across independently oriented periodic faces', async (context) => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    for (const [faceSameSense, coneSameSense, rotated] of [
        [false, false, false],
        [true, false, false],
        [false, true, true],
        [true, true, true]
    ]) {
        await context.test(JSON.stringify({ faceSameSense, coneSameSense, rotated }), async () => {
            const bytes = buildSeparateCircularCylinderFixture({
                coneContinuation: true,
                firstAngle: 1.2,
                secondAngle: 2.8,
                radius: 4.1,
                height: 7.6,
                faceSameSense,
                coneSameSense,
                rotated
            })
            const actual = await ReadStepFile(bytes)
            const expected = reference.ReadStepFile(bytes, null)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assert.equal(actual.meshes.length, expected.meshes.length)
            for (let faceIndex = 0; faceIndex < 2; faceIndex += 1) {
                assertReferenceFaceGraph(actual.meshes[0], expected.meshes[0], faceIndex)
            }
        })
    }
})
