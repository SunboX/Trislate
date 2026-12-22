import { BsplineKnotInsertion } from '../../../curves/bspline-knot-insertion.mjs'
import { BsplineSurfacePolynomial } from '../evaluation/surface-evaluation-polynomials.mjs'

/**
 * Selects a curve span using curve span cache parameters validity for one adaptor lifetime.
 * A valid previous span is retained even when a fresh knot lookup would choose a
 * different span near a knot. The caller owns the state for one synchronous adaptor.
 * @param {object} curve B-spline curve descriptor.
 * @param {number} parameter Normalized curve parameter.
 * @param {{span: number|null}} state Operation-local previously used span.
 * @param {number} degree B-spline degree.
 * @returns {number|null} Retained or newly located span.
 */
export function resolveAdaptorCacheSpan(curve, parameter, state, degree) {
    const knots = curve.knotVector, min = degree, max = knots.length - degree - 2
    const span = state.span
    if (span !== null && span !== undefined) {
        const delta = parameter - knots[span], length = knots[span + 1] - knots[span]
        if (!((delta < 0 && span !== min) || (delta >= length && span !== max))) {
            if (
                span === max ||
                BsplineKnotInsertion.exceedsKnotEpsilon(Math.abs(delta - length), parameter, knots[max + 1])
            ) {
                return span
            }
        }
    }
    const next = BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter)
    state.span = next
    return next
}
