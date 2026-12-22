import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('direct Cartesian cubic evaluation retains reference de Boor arithmetic at repeated knots and on extrapolation', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const multiplicity of [1, 2, 3]) {
        const knots = [-3, -0.61, 0.82, 4]
        const multiplicities = [4, multiplicity, 2, 4]
        const knotVector = knots.flatMap((value, index) => Array(multiplicities[index]).fill(value))
        const controlPoints = Array.from({ length: knotVector.length - 4 }, (_, i) =>
            [Math.sin(0.82 * i) * 21, -0.27 * i * i, i === 0 ? -0 : Math.cos(i * 0.71)]
        )
        const curve = { type: 'bspline_curve', degree: 3, knots, multiplicities, knotVector, controlPoints, domain: [-3, 4] }
        const parameters = [-3.2, -3, -2.93, -2, -0.61, -0.17, 0.8, 0.82, 0.99, 2.9, 4, 4.2]
        const expected = reference.TraceBSplineCurveProjection({ curve, point: [0.3, -0.17, 1.4], precision: 1e-7, parameters })
        assert.equal(expected.success, true)
        for (const sample of expected.evaluations) {
            assert.deepStrictEqual(BsplineCurve.evaluateParametricPosition(curve, sample.parameter, { clampParameter: false }), sample.d0Point)
        }
    }
})
