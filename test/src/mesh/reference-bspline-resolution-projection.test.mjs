import { StepEdgeParameters } from '../../../src/brep/transfer/edge-parameter.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})

for (const degree of [2, 3, 5]) {
    for (const rational of [false, true]) {
        test(`degree ${degree} ${rational ? 'rational' : 'polynomial'} endpoint projection retains reference cached resolution arithmetic`, async () => {
            const reference = await referencePromise
            const knots = [0, 0.37, 1.13, 2.9]
            const multiplicities = [degree + 1, 1, 1, degree + 1]
            const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
            const poleCount = knotVector.length - degree - 1
            const curve = {
                type: 'bspline_curve',
                degree,
                domain: [0, 2.9],
                knots,
                multiplicities,
                knotVector,
                controlPoints: Array.from({ length: poleCount }, (_, index) => [
                    11 + index * 0.13,
                    7 + ((index * index) % 5) * 0.21,
                    3 + index * 0.27
                ]),
                weights: rational ? Array.from({ length: poleCount }, (_, index) => 1 + (index % 3) * 0.15) : null
            }
            // A small offset along X requires projection near the finite endpoint.
            // Foot units also exercise the linear tolerance check at each endpoint.
            const point = curve.controlPoints[0].map((value, axis) => value + (axis === 0 ? 2e-5 : 0))
            for (const lengthUnitScale of [1, 1 / 25.4, 1 / 304.8]) {
                const workingCurve = {
                    ...curve,
                    controlPoints: curve.controlPoints.map((pole) => pole.map((value) => value * lengthUnitScale))
                }
                const precision = 0.03 * lengthUnitScale
                const expected = reference.TraceBSplineCurveProjection({
                    curve: workingCurve,
                    point: point.map((value) => value * lengthUnitScale),
                    precision
                })
                assert.equal(expected.success, true)
                assert.equal(precision * (1 / StepEdgeParameters.resolveBsplineCurveMaximumDerivativeBound(workingCurve)), expected.resolution)
                const actual = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, { lengthUnitScale, modelPrecision: 0.03 })
                assert.equal(actual, expected.parameter, JSON.stringify({ lengthUnitScale, expected: expected.parameter, actual }))
            }
        })
    }
}
