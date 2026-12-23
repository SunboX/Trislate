import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { assertReferenceFaceGraph } from '../helpers/reference-oriented-face-graph.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

for (const options of [
    {},
    { scale: 3.1, rotated: true },
    { firstAngle: 5.7, secondAngle: 3.4, radius: 1.3, height: 2.9 },
    { firstAngle: 0, secondAngle: 0 },
    { firstAngle: Math.PI, secondAngle: Math.PI, faceSameSense: true }
]) {
    test(`synthetic separate cylinder seam follows reference pcurve intersections ${JSON.stringify(options)}`, async () => {
        const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()
        const bytes = buildSeparateCircularCylinderFixture(options)
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.035 * (options.scale ?? 1), angularDeflection: 0.5 }
        const expected = reference.ReadStepFile(bytes, params)
        const actual = await ReadStepFile(bytes, params)
        assert.equal(actual.success, true)
        assert.equal(expected.success, true)
        assertReferenceFaceGraph(actual.meshes[0], expected.meshes[0], 0)
    })
}
