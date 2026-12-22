import { StepMeshingScope } from '../../../transfer/private-step-meshing-scope.mjs'
import { BsplineCurve } from './curve-and-descriptors.mjs'

/**
 * Prepares a point-only adaptor over a private producer's fresh curve.
 * 3D curve evaluator retains its interval/representation before each point evaluation call;
 * no endpoint knot inspection applies strictly inside a nonperiodic interval.
 * All other queries use the original callback, including after this scope ends.
 * @param {object} curve Private working or projected B-spline data.
 * @param {object|null} input Opaque producer lifetime.
 * @param {function(number): number[]|null} fallback Complete ordinary point dispatch.
 * @param {number[]|null} [adaptorBounds=null] Trim interval, including any geometric analysis extension. Defaults to the basis domain.
 * @param {{span: number|null}|null} [adaptorCache=null] Span shared with the same adaptor's derivative calls, or null for a fresh lookup.
 * @returns {(function(number): number[]|null)|null} Private evaluator, or no fast path.
 */
export function createPrivateBsplineCurvePointEvaluator(curve, input, fallback, adaptorBounds = null, adaptorCache = null) {
    // Test provenance before accessing any caller-owned curve property.
    if (!StepMeshingScope.isPrivateStepGeometryInputActive(input)) {
        return null
    }
    if (curve?.type !== 'bspline_curve' || curve.periodic === true || curve.parameterPeriodic === true) {
        return null
    }
    const domain = adaptorBounds ?? curve.domain
    if (!Array.isArray(domain) || domain.length !== 2 || !domain.every(Number.isFinite)) {
        return null
    }
    const [first, last] = domain
    if (!(first < last)) {
        return null
    }
    const cachedValue = BsplineCurve.createInteriorEvaluator(curve, adaptorCache)
    if (!cachedValue) {
        return null
    }
    return (parameter) => {
        if (
            StepMeshingScope.isPrivateStepGeometryInputActive(input) &&
            typeof parameter === 'number' &&
            parameter > first &&
            parameter < last &&
            curve.type === 'bspline_curve' &&
            curve.periodic !== true &&
            curve.parameterPeriodic !== true
        ) {
            const point = cachedValue(parameter)
            if (point) {
                return point
            }
        }
        return fallback(parameter)
    }
}
