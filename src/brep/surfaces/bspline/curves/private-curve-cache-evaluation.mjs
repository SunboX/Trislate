import { resolveAdaptorCacheSpan } from '../adaptors/adaptor-cache.mjs'
import { BsplineEvaluationTrace } from '../evaluation/evaluation-trace-context.mjs'
import { BsplineSurfacePolynomial } from '../evaluation/surface-evaluation-polynomials.mjs'

/**
 * Retains the representation of a private, nonperiodic curve for its producer's
 * synchronous adaptor lifetime, as 3D curve evaluator/B-spline curve span cache do. The
 * caller establishes ownership and handles trim endpoints before invoking point evaluation.
 * The existing span locator and coefficient compiler retain their exact ordered
 * arithmetic, including repeated-knot selection and rational direct division.
 * @param {object} curve Private working curve, inaccessible to caller mutation.
 * @param {function(object, number, number, number): object|null} prepare Existing coefficient resolver.
 * @param {function(object, number): number[]} evaluatePoint Span point evaluation evaluator returning a newly owned Cartesian point.
 * @param {{span: number|null}|null} [adaptorCache=null] Retained span shared with first and second derivatives, or null for a fresh span lookup.
 * @returns {(function(number): number[]|null)|null} point evaluation evaluator, or null for tracing or unsupported geometry.
 */
export function createPrivateCurveCacheEvaluator(curve, prepare, evaluatePoint, adaptorCache = null) {
    const flags = BsplineEvaluationTrace.resolveTraceFlags()
    if (flags.curveCache || flags.isoCache) {
        return null
    }
    const count = curve.controlPoints?.length ?? 0
    const degree = Math.max(0, Math.min(curve.degree, count - 1))
    const knots = curve.knotVector
    if (degree <= 0 || !Array.isArray(knots) || knots.length < 2 * degree + 2) {
        return null
    }
    let previousSpan = null
    let entry = null
    /**
     * Evaluates a point in the selected flat-knot span without sharing output coordinates.
     * @param {number} parameter Adaptor parameter between its exact trim endpoints.
     * @returns {number[]|null} Newly owned Cartesian point or null for an invalid span.
     */
    return (parameter) => {
        const span = adaptorCache
            ? resolveAdaptorCacheSpan(curve, parameter, adaptorCache, degree)
            : BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter)
        if (span === null) {
            return null
        }
        if (span !== previousSpan || !entry) {
            entry = prepare(curve, span, degree, count)
            previousSpan = span
        }
        if (!entry) {
            return null
        }
        return evaluatePoint(entry, (parameter - entry.spanStart) / entry.spanLength)
    }
}
