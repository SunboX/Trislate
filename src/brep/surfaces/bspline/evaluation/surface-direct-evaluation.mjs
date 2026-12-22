import { BsplineKnotInsertion } from '../../../curves/bspline-knot-insertion.mjs'
import { BsplineSurfaceBasisCache } from './surface-evaluation-basis-cache.mjs'
import { BsplineSurfacePolynomial } from './surface-evaluation-polynomials.mjs'

/**
 * Evaluates a homogeneous surface point using scalar reductions.
 * @param {object} surface Transferred B-spline support.
 * @param {number[]} uv Surface parameters, including analytic continuation.
 * @returns {number[]} Direct Cartesian point.
 */
export function evaluateBsplineSurfaceDirectPoint(surface, uv) {
    const [u, v] = BsplineSurfaceBasisCache.resolveEvaluationUv(surface, uv, false)
    const uSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, surface.uDegree, u)
    const vSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, surface.vDegree, v)
    return evaluateBsplineSurfaceDirectPointAtSpans(surface, u, v, uSpan, vSpan)
}

/**
 * Uses the adjusted parameters and explicit flat-knot indices passed to B-spline surface point evaluation by surface grid evaluation.
 * @param {object} surface Support surface descriptor for this operation with `uDegree`, `vDegree`, `controlPoints`.
 * @param {number} u U coordinate in the surface parameter space.
 * @param {number} v V coordinate in the surface parameter space.
 * @param {number} uSpan U span used by the operation.
 * @param {number} vSpan V span used by the operation.
 * @returns {number[]} B-spline surface direct point at spans.
 */
export function evaluateBsplineSurfaceDirectPointAtSpans(surface, u, v, uSpan, vSpan) {
    const uFirst = surface.uDegree <= surface.vDegree
    const firstDegree = uFirst ? surface.uDegree : surface.vDegree
    const secondDegree = uFirst ? surface.vDegree : surface.uDegree
    const firstKnots = BsplineSurfacePolynomial.buildCacheKnots(uFirst ? surface.uKnotVector : surface.vKnotVector, uFirst ? uSpan : vSpan, firstDegree)
    const secondKnots = BsplineSurfacePolynomial.buildCacheKnots(uFirst ? surface.vKnotVector : surface.uKnotVector, uFirst ? vSpan : uSpan, secondDegree)
    const points = []
    const weights = []
    for (let first = 0; first <= firstDegree; first += 1) {
        for (let second = 0; second <= secondDegree; second += 1) {
            const ui = BsplineSurfaceBasisCache.resolveControlIndex(
                uSpan - surface.uDegree + (uFirst ? first : second),
                surface.controlPoints.length,
                surface.uPeriodic
            )
            const vi = BsplineSurfaceBasisCache.resolveControlIndex(
                vSpan - surface.vDegree + (uFirst ? second : first),
                surface.controlPoints[0].length,
                surface.vPeriodic
            )
            points.push(surface.controlPoints[ui][vi])
            weights.push(surface.weights?.[ui]?.[vi] ?? 1)
        }
    }
    const rational = weights.some((value) => Math.abs(value - weights[0]) > BsplineKnotInsertion.knotComparisonEpsilon(weights[0]))
    const dimension = rational ? 4 : 3
    // Flatten the poles in the same order and with the same products as the former flatMap,
    // without per-pole temporary arrays: homogeneous (x*w, y*w, z*w, w) when rational.
    const poles = []
    for (let index = 0; index < points.length; index += 1) {
        const point = points[index]
        if (rational) {
            const poleWeight = weights[index]
            for (let axis = 0; axis < point.length; axis += 1) {
                poles.push(point[axis] * poleWeight)
            }
            poles.push(poleWeight)
        } else {
            for (let axis = 0; axis < point.length; axis += 1) {
                poles.push(point[axis])
            }
        }
    }
    BsplineSurfacePolynomial.applyEvaluationAtOffset(uFirst ? u : v, firstDegree, firstKnots, dimension * (secondDegree + 1), poles, 0)
    BsplineSurfacePolynomial.applyEvaluationAtOffset(uFirst ? v : u, secondDegree, secondKnots, dimension, poles, 0)
    const weight = rational ? poles[3] : 1
    // Fresh result array: callers may retain the returned point.
    return [poles[0] / weight, poles[1] / weight, poles[2] / weight]
}
