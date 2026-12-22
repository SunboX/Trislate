import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('reference knot coincidence advances across a repeated knot without widening its ULP tolerance', () => {
    // The knot search uses the floating-point spacing at min(abs(last knot), abs(U)).
    // Relative machine epsilon would also accept the second predecessor here.
    const knots = [0, 0, 0, 3, 3, 6, 6, 6]
    const epsilon = BsplineKnotInsertion.knotComparisonEpsilon(3)
    assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 2, 3 - epsilon), 4)
    assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 2, 3 - 2 * epsilon), 2)
})
