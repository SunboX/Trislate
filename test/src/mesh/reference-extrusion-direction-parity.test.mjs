import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { encodePhysicalExtrusionBounds } from '../helpers/physical-extrusion-bounds.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const direction of [
    [1, 2, 3],
    [0.17, -0.39, -0.82],
    [7, 13, 19],
    [-0.27, 0.53, 0.81]
]) {
    test(`natural extrusion transfers a direction and curve-adaptor endpoints: ${direction}`, async () => {
        const reference = await referenceReady
        const source = new TextDecoder().decode(buildFiniteExtrusionFixture(true))
        const bytes = new TextEncoder().encode(
            source.replace("#15=DIRECTION('',(0.,0.,1.));", `#15=DIRECTION('',(${direction.join(',')}));`)
        )
        for (const linearUnit of ['millimeter', 'meter', 'foot']) {
            const parameters = { linearUnit }
            const actual = await ReadStepFile(bytes, parameters)
            const expected = reference.ReadStepFile(encodePhysicalExtrusionBounds(bytes, parameters), parameters)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
            assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
        }
    })
}
