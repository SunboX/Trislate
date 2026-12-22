import { BsplineKnotInsertion } from '../../../curves/bspline-knot-insertion.mjs'
import { BsplineSurfacePolynomial } from './surface-evaluation-polynomials.mjs'

// U and V of resolveSurfaceCacheSpans for the validity test, which reads them from storage.
// The test converts its parameter only through arithmetic and Math.abs, exactly the ToNumber of a
// Float64Array store, so every primitive coordinate keeps its result.
const argumentParameters = new Float64Array(2)

/**
 * Applies surface patch validity check before rebuilding both axis spans.
 * Subtracting span start before checking the distance to the next knot can round
 * differently from knot span lookup's direct knot subtraction. Reuse is therefore
 * observable at repeated knots even when both polynomial pieces are continuous.
 * A fresh search receives the original coordinates, whose finite-number check
 * rejects a coordinate that is not a number.
 * @param {object} surface Complete spline descriptor.
 * @param {number} u Normalized U parameter.
 * @param {number} v Normalized V parameter.
 * @param {number[]|null} previous Last adaptor-owned span pair.
 * @returns {number[]} Retained or freshly located U/V spans.
 */
export function resolveSurfaceCacheSpans(surface, u, v, previous) {
    if (previous) {
        argumentParameters[0] = u
        argumentParameters[1] = v
        if (
            isValid(surface.uKnotVector, surface.uDegree, surface.uPeriodic, argumentParameters, 0, previous[0]) &&
            isValid(surface.vKnotVector, surface.vDegree, surface.vPeriodic, argumentParameters, 1, previous[1])
        ) {
            return previous
        }
    }
    return [
        BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, surface.uDegree, u),
        BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, surface.vDegree, v)
    ]
}

/**
 * Runs {@link resolveSurfaceCacheSpans} on numeric U and V read from packed storage.
 * Hot evaluators keep their normalized parameters in a Float64Array; reading them here
 * instead of receiving them as arguments keeps both doubles unboxed when this call is
 * not inlined. The validity tests and span searches are the same statements.
 * @param {object} surface Complete spline descriptor.
 * @param {Float64Array} parameters Storage holding the normalized U at index 0 and V at index 1.
 * @param {number[]|null} previous Last adaptor-owned span pair.
 * @returns {number[]} Retained or freshly located U/V spans.
 */
export function resolveSurfaceCacheSpansAt(surface, parameters, previous) {
    if (
        previous &&
        isValid(surface.uKnotVector, surface.uDegree, surface.uPeriodic, parameters, 0, previous[0]) &&
        isValid(surface.vKnotVector, surface.vDegree, surface.vPeriodic, parameters, 1, previous[1])
    ) {
        return previous
    }
    return [
        BsplineSurfacePolynomial.locateCacheSpanAt(surface.uKnotVector, surface.uDegree, parameters, 0),
        BsplineSurfacePolynomial.locateCacheSpanAt(surface.vKnotVector, surface.vDegree, parameters, 1)
    ]
}

/**
 * Ports curve span validity check, including its first/final-span extension.
 * The parameter is read from storage, so it never crosses this call as a boxed double when
 * the compiler's inlining budget leaves the second axis test as a call.
 * @param {number[]} knots Expanded axis knots.
 * @param {number} degree Polynomial degree.
 * @param {boolean} periodic Whether periodic normalization applies.
 * @param {Float64Array} parameters Storage holding the requested axis parameter.
 * @param {number} index Index of the requested axis parameter inside `parameters`.
 * @param {number|null} span Last cache span.
 * @returns {boolean} Whether the previous span remains valid for this parameter.
 */
function isValid(knots, degree, periodic, parameters, index, span) {
    if (span == null) {
        return false
    }
    let parameter = parameters[index]
    const first = degree
    const last = knots.length - degree - 2
    const lower = knots[first]
    const upper = knots[last + 1]
    if (periodic) {
        parameter = normalizeCacheAxisParameter(parameter, lower, upper)
    }
    const delta = parameter - knots[span]
    const length = knots[span + 1] - knots[span]
    // The first and final polynomial pieces also cover extrapolation
    // outside the natural range at their respective ends.
    if ((delta < 0 && span !== first) || (delta >= length && span !== last)) {
        return false
    }
    if (span === last) {
        return true
    }
    // BsplineKnotInsertion.exceedsKnotEpsilon(gap, parameter, upper), written out: once the caller's
    // inlining budget is spent, that call would receive three boxed doubles. The relative bound decides
    // almost every query; only a gap within it reaches the exact local floating-point spacing.
    const gap = Math.abs(delta - length)
    const magnitude = Math.min(Math.abs(parameter), Math.abs(upper))
    return gap > Math.max(Number.MIN_VALUE, magnitude * Number.EPSILON) || gap > BsplineKnotInsertion.knotComparisonEpsilon(magnitude)
}

/**
 * Applies periodic curve parameter wrapping using the flat knot sequence's natural bounds.
 * @param {number} parameter Requested U or V value before periodic normalization.
 * @param {number} lower First knot of the natural interval.
 * @param {number} upper Last knot of the natural interval.
 * @returns {number} Equivalent parameter in the natural interval, with in-range endpoints kept as supplied.
 */
export function normalizeCacheAxisParameter(parameter, lower, upper) {
    const period = upper - lower
    if (parameter < lower) {
        return parameter + period * (Math.trunc((lower - parameter) / period) + 1)
    }
    if (parameter > upper) {
        return parameter - period * (Math.trunc((parameter - upper) / period) + 1)
    }
    return parameter
}
