import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {},
    printErr: () => {}
})

test('linear and quadratic point evaluation reductions match at span changes, trim endpoints and extrapolated parameters', () => {
    const knots = [-0.7, -0.19, 0.1, 0.61, 1.53]
    const parameters = [-0.91, -0.7, -0.51, -0.19, -0, 0.1, 0.17, 0.61, 1.39, 1.53, 1.79]
    for (const degree of [1, 2]) {
        const multiplicities = [degree + 1, 1, degree, 1, degree + 1]
        const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
        for (const planar of [true, false]) {
            const controlPoints = Array.from({ length: knotVector.length - degree - 1 }, (_, index) => [
                index * 0.37 - 0.3,
                index % 2 ? 0.35 - index * 0.54 : -0,
                planar ? 0 : 0.021 * index * index
            ])
            for (const rational of [true, false]) {
                // An initially constant-weight interval and later varying weights exercise
                // B-spline evaluation setup's local choice of Cartesian or homogeneous coordinates.
                const weights = rational ? controlPoints.map((_, index) => (index <= degree ? 0.91 : 1 + index * 0.23)) : null
                const curve = {
                    type: 'bspline_curve',
                    degree,
                    knotVector,
                    knots,
                    multiplicities,
                    controlPoints,
                    weights,
                    domain: [knots[0], knots.at(-1)]
                }
                const trace = reference.TraceBSplineCurveProjection({ curve, point: [0.2, 0.3, 0.4], precision: 1e-7, parameters })
                assert.equal(trace.success, true)
                assert.equal(trace.evaluations.length, parameters.length)
                const input = planar ? { ...curve, controlPoints: controlPoints.map((point) => point.slice(0, 2)) } : curve
                for (const row of trace.evaluations) {
                    const actual = BsplineCurve.evaluateParametricPosition(input, row.parameter, { clampParameter: false })
                    assert.deepStrictEqual(actual, row.d0Point)
                }
            }
        }
    }
})
