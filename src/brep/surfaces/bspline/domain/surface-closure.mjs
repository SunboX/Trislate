import { BsplineKnotInsertion } from '../../../curves/bspline-knot-insertion.mjs'
import { CachedSurfaceEvaluation } from '../evaluation/surface-evaluation-cache.mjs'
import { BsplineIsoProjection } from '../projection/surface-iso-curve-projection.mjs'
import { BsplineProjectionResolution } from '../projection/surface-projection-resolution.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { evaluateBsplineSurfaceDirectPoint } from '../evaluation/surface-direct-evaluation.mjs'

/**
 * Tests an untrimmed B-spline surface for closure along U or V.
 *
 * Measure closure from geometry independently of STEP's descriptive flags. Precision,
 * poles and coincidenceTolerance must use the same length unit; working geometry uses millimetres.
 * The returned gap remains the measured boundary gap even when the midpoint test rejects closure.
 *
 * @param {object} surface B-spline evaluator descriptor with natural parameter domains.
 * @param {0|1} axis Direction to test, U or V.
 * @param {number} [precision=1e-7] Requested geometric closure tolerance.
 * @param {number} [coincidenceTolerance=1e-7] Geometric coincidenceTolerance expressed in the descriptor's length unit.
 * @returns {{closed: boolean, geometricallyClosed: boolean, gap: number}} Closure decision and diagnostic gap.
 */
export function resolveBsplineSurfaceClosure(surface, axis, precision = 1e-7, coincidenceTolerance = 1e-7) {
    const domain = axis === 0 ? surface.uDomain : surface.vDomain
    const periodic = axis === 0 ? surface.uPeriodic : surface.vPeriodic
    const effectiveSupportSurface =
        BsplineProjectionResolution.isSurfaceAxisRational(surface, 0) || BsplineProjectionResolution.isSurfaceAxisRational(surface, 1) ? surface : { ...surface, weights: null }
    if (periodic || areBoundaryIsoCurvesEqual(effectiveSupportSurface, axis, domain, coincidenceTolerance)) {
        return { closed: true, geometricallyClosed: true, gap: 0 }
    }

    const axisPoleCount = axis === 0 ? surface.controlPoints.length : surface.controlPoints[0].length
    if (axisPoleCount < 3) {
        return { closed: false, geometricallyClosed: false, gap: Math.sqrt(Number.MAX_VALUE) }
    }
    const degree = axis === 0 ? surface.uDegree : surface.vDegree
    const multiplicities = axis === 0 ? surface.uMultiplicities : surface.vMultiplicities
    const knots = axis === 0 ? surface.uKnotVector : surface.vKnotVector
    const firstMultiplicity = multiplicities?.[0] ?? knots.filter((value) => value === knots[0]).length
    const lastMultiplicity = multiplicities?.at(-1) ?? knots.filter((value) => value === knots.at(-1)).length
    const usesValues = BsplineProjectionResolution.isSurfaceAxisRational(surface, axis) || firstMultiplicity !== degree + 1 || lastMultiplicity !== degree + 1
    let maximumSquared = -1
    let middleSquared = -1
    if (usesValues) {
        const orthogonalKnots = (axis === 0 ? surface.vKnots : surface.uKnots) ?? [
            ...new Set(axis === 0 ? surface.vKnotVector : surface.uKnotVector)
        ]
        const parameters = [orthogonalKnots[0]]
        for (let index = 1; index < orthogonalKnots.length; index += 1) {
            parameters.push(0.5 * (orthogonalKnots[index - 1] + orthogonalKnots[index]))
        }
        for (let index = 0; index < parameters.length; index += 1) {
            const orthogonal = parameters[index]
            // Closure test along U uses the cached adaptor for the first probe and direct surface point evaluation
            // for subsequent probes; V closure test retains the adaptor throughout.
            const evaluate = axis === 0 && index > 0 ? evaluateBsplineSurfaceDirectPoint : CachedSurfaceEvaluation.evaluateCachedPoint
            const first = evaluate(effectiveSupportSurface, axis === 0 ? [domain[0], orthogonal] : [orthogonal, domain[0]], { clampUv: false })
            const last = evaluate(effectiveSupportSurface, axis === 0 ? [domain[1], orthogonal] : [orthogonal, domain[1]], { clampUv: false })
            const distance = GeometryMath.pointDistanceSquared(first, last)
            if (distance > maximumSquared) {
                maximumSquared = distance
                const midpoint = (domain[0] + domain[1]) / 2
                const middle = evaluate(effectiveSupportSurface, axis === 0 ? [midpoint, orthogonal] : [orthogonal, midpoint], { clampUv: false })
                middleSquared = GeometryMath.pointDistanceSquared(first, middle)
            }
        }
    } else {
        const count = axis === 0 ? surface.controlPoints[0].length : surface.controlPoints.length
        const middleIndex = Math.floor(axisPoleCount / 2)
        for (let index = 0; index < count; index += 1) {
            const first = axis === 0 ? surface.controlPoints[0][index] : surface.controlPoints[index][0]
            const last = axis === 0 ? surface.controlPoints.at(-1)[index] : surface.controlPoints[index].at(-1)
            const distance = GeometryMath.pointDistanceSquared(first, last)
            if (distance > maximumSquared) {
                maximumSquared = distance
                const middle = axis === 0 ? surface.controlPoints[middleIndex][index] : surface.controlPoints[index][middleIndex]
                middleSquared = GeometryMath.pointDistanceSquared(first, middle)
            }
        }
    }
    const gap = Math.sqrt(maximumSquared)
    const rejectedByMiddle = middleSquared > 0 && gap > Math.sqrt(middleSquared)
    return { closed: !rejectedByMiddle && gap <= Math.max(precision, coincidenceTolerance), geometricallyClosed: false, gap }
}

/**
 * Applies surface closure tests along U and V for natural face construction.
 * For face construction, accept a periodic axis directly. Otherwise compare
 * only the B-spline curves on the opposite boundaries.
 * @param {object} surface B-spline descriptor in the same length unit as coincidenceTolerance.
 * @param {0|1} axis U or V direction.
 * @param {number} [coincidenceTolerance=1e-7] linear tolerance in descriptor units.
 * @returns {boolean} Whether face construction shares the opposite boundary edges.
 */
export function isBsplineSurfaceAxisClosed(surface, axis, coincidenceTolerance = 1e-7) {
    const periodic = axis === 0 ? surface.uPeriodic : surface.vPeriodic
    const domain = axis === 0 ? surface.uDomain : surface.vDomain
    const effectiveSupportSurface =
        BsplineProjectionResolution.isSurfaceAxisRational(surface, 0) || BsplineProjectionResolution.isSurfaceAxisRational(surface, 1) ? surface : { ...surface, weights: null }
    return Boolean(periodic) || areBoundaryIsoCurvesEqual(effectiveSupportSurface, axis, domain, coincidenceTolerance)
}

/**
 * Compares boundary iso poles and weights as B-spline equality test does.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {number} axis Axis used by the operation.
 * @param {number[]} domain Admissible parameter range for the operation.
 * @param {number} coincidenceTolerance linear tolerance used by the operation.
 * @returns {boolean} Whether the operation succeeds.
 */
function areBoundaryIsoCurvesEqual(surface, axis, domain, coincidenceTolerance) {
    const first = BsplineIsoProjection.resolveIsoCurvePoles(surface, axis, domain[0])
    const last = BsplineIsoProjection.resolveIsoCurvePoles(surface, axis, domain[1])
    if (!first || !last || first.poles.length !== last.poles.length) {
        return false
    }
    const firstRational = hasVaryingWeights(first.weights)
    if (firstRational !== hasVaryingWeights(last.weights)) {
        return false
    }
    for (let index = 0; index < first.poles.length; index += 1) {
        for (let component = 0; component < 3; component += 1) {
            if (Math.abs(first.poles[index][component] - last.poles[index][component]) > coincidenceTolerance) {
                return false
            }
        }
        if (firstRational && Math.abs(first.weights[index] - last.weights[index]) > BsplineKnotInsertion.knotComparisonEpsilon(first.weights[index])) {
            return false
        }
    }
    return true
}

/**
 * Resolves the rational flag retained by the iso curve constructor.
 * @param {number[]|null} weights Weights used by the operation.
 * @returns {boolean} Whether the input meets the varying weights condition.
 */
function hasVaryingWeights(weights) {
    if (!weights) {
        return false
    }
    for (let index = 1; index < weights.length; index += 1) {
        if (Math.abs(weights[index] - weights[index - 1]) > BsplineKnotInsertion.knotComparisonEpsilon(weights[index - 1])) {
            return true
        }
    }
    return false
}
