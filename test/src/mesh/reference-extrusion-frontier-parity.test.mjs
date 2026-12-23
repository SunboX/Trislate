import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referenceReady = require(REFERENCE_MODULE)()

for (const { degree, rational } of [
    { degree: 2, rational: false },
    { degree: 3, rational: false },
    { degree: 3, rational: true }
]) {
    test(`extrusion physical pcurve allocation preserves reference geometry for degree ${degree}, rational ${rational}`, async () => {
        const reference = await referenceReady
        for (const sameSense of [false, true]) {
            for (const linearUnit of ['millimeter', 'meter']) {
                const options = { degree, rational, faceSense: sameSense, boundSense: sameSense }
                const { bytes } = buildBsplineExtrusionWireFixture(options)
                const parameters = { linearUnit }
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.ok(expected.meshes[0].index.array.length > 0)
                assert.equal(
                    compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true }).equal,
                    true,
                    JSON.stringify({ options, parameters })
                )
            }
        }
    })
}
