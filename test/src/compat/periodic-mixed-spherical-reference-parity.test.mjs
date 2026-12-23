import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildMixedSphericalTrimStep } from '../helpers/mixed-spherical-trim-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const radius of [0.7, 3.1]) {
    for (const sphereAxis of [[0, 1, 1], [0, 0.3, 1]]) {
        for (const reverseCircleEdge of [false, true]) {
            test(`periodic mixed spherical wires retain reference physical cuts: ${radius}, ${sphereAxis}, ${reverseCircleEdge}`, async () => {
                const bytes = buildMixedSphericalTrimStep(reverseCircleEdge, { radius, sphereAxis })
                for (const [linearUnit, scale] of [['millimeter', 1], ['inch', 1 / 25.4], ['foot', 1 / 304.8]]) {
                    const parameters = {
                        linearUnit,
                        linearDeflectionType: 'absolute_value',
                        linearDeflection: radius * 0.01 * scale,
                        angularDeflection: 0.37
                    }
                    const expected = (await referencePromise).ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
                }
            })
        }
    }
}
