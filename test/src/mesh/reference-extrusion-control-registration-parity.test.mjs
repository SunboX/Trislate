import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { encodePhysicalExtrusionBounds } from '../helpers/physical-extrusion-bounds.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const bytes = buildFiniteExtrusionFixture(true, 'rational-bspline')

for (const parameters of [
    { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
    { linearUnit: 'meter' }
]) {
    test(`natural extrusion preserves registered nodes and reference triangles: ${JSON.stringify(parameters)}`, async () => {
        const reference = await referenceReady
        const actual = await ReadStepFile(bytes, parameters)
        const expected = reference.ReadStepFile(encodePhysicalExtrusionBounds(bytes, parameters), parameters)
        const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
    })
}
