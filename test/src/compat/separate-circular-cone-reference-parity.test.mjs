import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { assertReferenceFaceGraph } from '../helpers/reference-oriented-face-graph.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('separate circular cone seams retain reference graphs across rotated and scaled synthetic surfaces', async (context) => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    for (const options of [
        { firstAngle: 0.3, secondAngle: 2.1 },
        { firstAngle: 0.7, secondAngle: 1.8, rotated: true, scale: 0.4 },
        { firstAngle: 1.2, secondAngle: 2.8, radius: 4.1, height: 7.6, faceSameSense: true }
    ]) {
        await context.test(JSON.stringify(options), async () => {
            const bytes = buildSeparateCircularCylinderFixture({ ...options, coneContinuation: true })
            const expected = reference.ReadStepFile(bytes, null)
            const actual = await ReadStepFile(bytes)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assertReferenceFaceGraph(actual.meshes[0], expected.meshes[0], 1)
        })
    }
})
