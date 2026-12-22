import { StepBsplineGeometry } from '../../../src/brep/surfaces/bspline/curves/step-bspline-descriptors.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Builds a minimal STEP descriptor with an explicit closed-curve declaration. */
function closedCurveEntity(closed) {
    const poles = [[-2, 0, 0], [1, 2, 0], [1, -2, 0], [-2, 0, 0]]
        .map((point) => ({ name: 'CARTESIAN_POINT', linkedArgs: ['', point] }))
    return { name: 'B_SPLINE_CURVE_WITH_KNOTS', linkedArgs: ['', 3, poles, '.UNSPECIFIED.', closed ? '.T.' : '.F.', '.F.', [4, 4], [0, 1]] }
}

test('declared closed B-splines retain reference periodic parameters beyond their principal domain', () => {
    const curve = StepBsplineGeometry.describeBsplineCurve(closedCurveEntity(true))
    assert.equal(curve.parameterPeriodic, true)
    const epsilon = Number.EPSILON
    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, 1 + epsilon, 0, { clampParameter: false }),
        BsplineCurve.evaluateDerivatives(curve, epsilon, 0, { clampParameter: false }))
    assert.deepEqual(BsplineCurve.evaluatePoint(curve, 1.25), BsplineCurve.evaluatePoint(curve, 0.25))
    assert.deepEqual(BsplineCurve.evaluatePoint(curve, -0.25), BsplineCurve.evaluatePoint(curve, 0.75))
    const trimmed = { ...curve, domain: [0.2, 0.8] }
    assert.deepEqual(BsplineCurve.evaluateDerivatives(trimmed, 1.25, 0, { clampParameter: false }),
        BsplineCurve.evaluateDerivatives(curve, 0.25, 0, { clampParameter: false }))
})

test('coincident endpoints alone do not force reference STEP periodic transfer', () => {
    const curve = StepBsplineGeometry.describeBsplineCurve(closedCurveEntity(false))
    assert.notEqual(curve.parameterPeriodic, true)
    assert.deepEqual(BsplineCurve.evaluatePoint(curve, 1.25), curve.controlPoints.at(-1))
})
