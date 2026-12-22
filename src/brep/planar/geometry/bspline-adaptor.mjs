import { BsplineKnotInsertion } from '../../curves/bspline-knot-insertion.mjs'
import { BsplineSurfacePolynomial } from '../../surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'

/**
 * Creates a planar curve evaluator that reuses its polynomial within a valid knot span.
 * @param {object} curve Polynomial B-spline pcurve.
 * @param {number[]} bounds Adaptor parameter bounds.
 * @returns {{value: Function, derivatives: Function}} Stateful point and derivative evaluator.
 */
export function createPlanarBsplineAdaptor(curve, bounds) {
    let span = null
    const knots = curve.knotVector, degree = curve.degree, first = degree, last = knots.length - degree - 2
    /**
     * Checks whether the current parameter still belongs to the cached span.
     * @param {number} parameter Curve parameter.
     * @returns {number} Retained or newly located flat-knot span.
     */
    function resolve(parameter) {
        if (span !== null) {
            const delta = parameter - knots[span], length = knots[span + 1] - knots[span]
            if (!((delta < 0 && span !== first) || (delta >= length && span !== last))) {
                if (span === last || Math.abs(delta - length) > BsplineKnotInsertion.knotComparisonEpsilon(Math.min(Math.abs(knots[last + 1]), Math.abs(parameter)))) {
                    return span
                }
            }
        }
        span = BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter)
        return span
    }
    return {
        /**
         * Evaluates a point, reusing the cached polynomial while its span remains valid.
         * @param {number} parameter Curve parameter.
         * @returns {number[]} Evaluated point.
         */
        value(parameter) {
            if (bounds.includes(parameter)) {
                return BsplineCurve.evaluateAdaptorPoint(curve, parameter, bounds)
            }
            return BsplineCurve.evaluateCachedSpanPoint(curve, parameter, bounds, resolve(parameter))
        },
        /**
         * Evaluates derivatives using the same state as point evaluation.
         * @param {number} parameter Curve parameter.
         * @param {number} order Highest derivative order.
         * @returns {number[][]} Point and derivatives.
         */
        derivatives(parameter, order) {
            if (bounds.includes(parameter)) {
                return BsplineCurve.evaluateDerivatives(curve, parameter, order, { clampParameter: false, adaptorBounds: bounds })
            }
            return BsplineCurve.evaluateDerivatives(curve, parameter, order, {
                clampParameter: false,
                adaptorBounds: bounds,
                computedSpan: resolve(parameter)
            })
        }
    }
}
