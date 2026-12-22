import { resolveAdaptorCacheSpan } from '../adaptors/adaptor-cache.mjs'
import { BsplineEvaluationTrace } from '../evaluation/evaluation-trace-context.mjs'
import { StepMeshingScope } from '../../../transfer/private-step-meshing-scope.mjs'

/**
 * Samples a private Cartesian spline for polyline projection.
 * Curve point evaluation retains its B-spline curve span cache across consecutive stations.
 * Keeping the active polynomial and its three Horner accumulators local avoids
 * allocating an XYZ at every station. Only the closest retained point escapes.
 * @param {object} curve Internally extracted iso curve in working coordinates.
 * @param {number[]} domain Original adaptor trim limits used by local position evaluation.
 * @param {{span:number|null}} state geometry evaluation span shared with subsequent derivative calls.
 * @param {object|null} input Private STEP evaluation lifetime.
 * @param {function(object,number,number,number): object|null} prepare Compiles the selected polynomial interval.
 * @param {function(number):number[]} ordinary Complete curve point evaluation evaluator.
 * @returns {import('./types.mjs').ProjectedSegmentSampler|null} Batch sampler for this adaptor, or null for the generic curve path.
 */
export function createProjectedSegmentSampler(curve, domain, state, input, prepare, ordinary) {
    if (!StepMeshingScope.isPrivateStepGeometryInputActive(input, true) || curve?.type !== 'bspline_curve' ||
        curve.weights || curve.periodic || curve.parameterPeriodic) {
        return null
    }
    const flags = BsplineEvaluationTrace.resolveTraceFlags()
    if (flags.curveCache || flags.isoCache || !(domain?.[0] < domain?.[1])) {
        return null
    }
    const degree = curve.degree
    const count = curve.controlPoints.length
    if (!(degree > 0 && degree < count && curve.knotVector.length >= 2 * degree + 2)) {
        return null
    }
    let previousSpan = null
    let polynomial = null
    /**
     * Visits every sample, including the endpoint computed as start + step * count.
     * The retained span advances even when a station loses the distance comparison.
     * @param {number[]} target Point being projected.
     * @param {number} start Parameter of the first station.
     * @param {number} step Parameter increment between stations.
     * @param {number} segments Number of intervals; both endpoints participate.
     * @param {number} limit Previous retained gap squared.
     * @returns {{parameter:number,point:number[],distance:number}|null} Strictly nearer sample, or null when the previous one wins.
     */
    return (target, start, step, segments, limit) => {
        const privateGeometry = StepMeshingScope.isPrivateStepGeometryInputActive(input, true)
        // The station and the retained sample stay plain numbers: a coordinate that starts as
        // undefined, or a parameter that starts as null, is boxed at every assignment.
        let found = false
        let closest = 0
        let bestX = 0
        let bestY = 0
        let bestZ = 0
        for (let index = 0; index <= segments; index++) {
            const parameter = start + step * index
            let x = 0
            let y = 0
            let z = 0
            // The Horner loop runs at least once (degree > 0), so it always yields a number.
            let evaluated = false
            if (privateGeometry && parameter > domain[0] && parameter < domain[1]) {
                const span = resolveAdaptorCacheSpan(curve, parameter, state, degree)
                if (span !== previousSpan || !polynomial) {
                    polynomial = span === null ? null : prepare(curve, span, degree, count)
                    previousSpan = span
                }
                if (polynomial) {
                    const t = (parameter - polynomial.spanStart) / polynomial.spanLength
                    const coefficients = polynomial.coefficients
                    let offset = degree * 3
                    x = coefficients[offset]
                    y = coefficients[offset + 1]
                    z = coefficients[offset + 2]
                    while (offset > 0) {
                        offset -= 3
                        x = x * t + coefficients[offset]
                        y = y * t + coefficients[offset + 1]
                        z = z * t + coefficients[offset + 2]
                    }
                    evaluated = true
                }
            }
            if (!evaluated) {
                const point = ordinary(parameter)
                x = point[0]
                y = point[1]
                z = point[2]
            }
            const distance = (target[0] - x) ** 2 + (target[1] - y) ** 2 + (target[2] - z) ** 2
            if (distance < limit) {
                limit = distance
                found = true
                closest = parameter
                bestX = x
                bestY = y
                bestZ = z
            }
        }
        return found ? { parameter: closest, point: [bestX, bestY, bestZ], distance: limit } : null
    }
}
