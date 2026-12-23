import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const radius of [0.7, 3.1]) {
    for (const sphereAxis of [[0.2, 0.1, 1], [-0.3, 0.2, 1]]) {
        for (const phase of [0.17, 0.79]) {
            test(`oblique single-circle sphere caps retain reference seam allocation: ${radius}, ${sphereAxis}, ${phase}`, async () => {
                const bytes = buildClosedSphericalCircleFixture({ radius, sphereAxis, phase, singleEdge: true })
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
