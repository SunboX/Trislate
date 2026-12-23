import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { buildClosedSphericalSplineFixture } from '../helpers/closed-spherical-spline-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_MODULE)()

for (const [trim, buildFixture] of [
    ['circle', buildClosedSphericalCircleFixture],
    ['rational B-spline', buildClosedSphericalSplineFixture]
]) {
    for (const [latitude, radius, phase, linearUnit, millimetersPerUnit] of [
        [1.21, 2.3, 0, 'millimeter', 1],
        [-1.32, 5.1, 0.37, 'inch', 25.4]
    ]) {
        test(`a ${trim} cap at latitude ${latitude} retains the reference frontier without interior sphere nodes`, async () => {
            const bytes = buildFixture({
                radius,
                latitude,
                phase,
                singleEdge: true,
                // The spline control polygon and the circle traverse the latitude in opposite directions.
                sameSense: (trim === 'circle') === (latitude > 0),
                permutation: phase === 0 ? [0, 1, 2] : [1, 2, 0],
                translation: phase === 0 ? [0, 0, 0] : [1.3, -2.7, 4.1]
            })
            const reference = await referenceReady
            const parameters = {
                linearUnit,
                linearDeflectionType: 'absolute_value',
                linearDeflection: (radius * 0.035) / millimetersPerUnit,
                angularDeflection: 1
            }
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
        })
    }
}
