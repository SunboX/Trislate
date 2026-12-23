import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knots.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createTrimmedPlanarSplineFixture } from '../helpers/trimmed-planar-spline-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const degree of [2, 3, 4]) {
    test(`trimmed degree-${degree} planar splines retain reference bounds and endpoints across units and instances`, async () => {
        const reference = await referencePromise
        for (const range of [[0.07, 0.92], [0.3, 0.7], [1e-10, 0.31]]) for (const factor of [1, 25.4, 1000]) {
            const input = createTrimmedPlanarSplineFixture(degree, range, factor)
            const instances = buildRepeatedStepInstanceFixture(input, [
                { origin: [1.7, -0.3, 2.1], zAxis: [0, 0, 1], xAxis: [Math.cos(0.31), Math.sin(0.31), 0] },
                { origin: [-0.7, 3.3, -1.1], zAxis: [1, 0, 0], xAxis: [0, 1, 0] }
            ])
            const outputs = [null, { linearUnit: 'inch' }, { linearUnit: 'meter' }]
            for (const bytes of [input, instances]) for (const parameters of outputs) {
                const expected = reference.ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected, JSON.stringify({ range, factor, parameters }))
            }
        }
    })
}

test('nearby trim parameters share the reference allocation group at an existing degree-multiplicity knot', () => {
    // Knot insertion setup keeps the first knot insertion parameter in each
    // Eps group before counting storage. No insertion is needed at this knot.
    for (const degree of [1, 2, 3, 5]) for (const rational of [false, true]) {
        const curve = {
            degree, periodic: false, knots: [0, 0.5, 1], mults: [degree + 1, degree, degree + 1],
            poles: Array.from({ length: 2 * degree + 1 }, (_value, index) => [index * 0.13, index * index * 0.07, index * 0.11])
        }
        if (rational) curve.weights = curve.poles.map((_point, index) => 1 + index * 0.17)
        const original = structuredClone(curve)
        const parameters = [0.5 + Number.EPSILON, 0.5 + 1.5 * Number.EPSILON]
        assert.equal(BsplineKnotInsertion.insertTrimKnots(curve, parameters, Number.EPSILON), curve)
        assert.deepStrictEqual(curve, original)
    }
})
