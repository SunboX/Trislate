import { RailCurveDerivatives } from '../../../src/mesh/sampler/bspline/rails/curve-derivative-state.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

/**
 * Describes a nearly straight quadratic span in the working coordinate system.
 * @param {number} secondDerivative Constant second derivative along the Y axis.
 * @returns {object} Quadratic B-spline over the unit parameter interval.
 */
function describeAlmostLinearSpan(secondDerivative) {
    return {
        type: 'bspline_curve',
        degree: 2,
        controlPoints: [[0, 0, 0], [0.5, 0, 0], [1, secondDerivative / 2, 0]],
        knotVector: [0, 0, 0, 1, 1, 1],
        domain: [0, 1]
    }
}

test('spline step estimation rejects curvature below the linear tolerance', () => {
    // Curve parameter step estimation requires tangent, second derivative and normal
    // magnitudes above the linear tolerance of 1e-7 in working units.
    const state = RailCurveDerivatives.estimateLinearExtrusionCurveStep(describeAlmostLinearSpan(2e-8), 0, 0.5, 0.1)
    assert.equal(state.notDone, true)
})

test('spline step estimation retains curvature above the linear tolerance after unit conversion', () => {
    const state = RailCurveDerivatives.estimateLinearExtrusionCurveStep(describeAlmostLinearSpan(2e-8), 0, 0.5, 0.1, { lengthUnitScale: 100 })
    assert.equal(state.notDone, false)
    assert.ok(state.step > 0)
})
