import { evaluateBsplineRegularNormal } from '../../../../brep/surfaces/bspline/evaluation/normal.mjs'
import { hasSingleBsplineContinuityInterval } from './range-continuity.mjs'

/**
 * Constructs the initial parameter intervals before clipping them to the face.
 *
 * A single CN interval uses internal pole-count subdivisions when there are more than two
 * poles. Otherwise the solver uses the continuity intervals of the selected axis,
 * retaining both support endpoints. Clipping and singularity subdivision happen afterward.
 *
 * @param {object} surface B-spline support descriptor.
 * @param {0|1} axis Parameter axis.
 * @param {number[]} range Current adjusted face range.
 * @param {number[]|null} [adaptorDomain=null] Healed rectangular support interval, when present.
 * @returns {number[]} Initial unrestricted interval array.
 */
export function buildBsplineRangeIntervals(surface, axis, range, adaptorDomain = null) {
    const knots = axis === 0 ? surface.uKnotVector : surface.vKnotVector
    const uniqueKnots = collectUniqueSurfaceKnots(knots)
    const domain = (axis === 0 ? surface.uDomain : surface.vDomain) ?? [uniqueKnots[0], uniqueKnots.at(-1)]
    const periodic = axis === 0 ? surface.uPeriodic === true : surface.vPeriodic === true
    if (periodic && adaptorDomain) {
        return buildPeriodicAdaptorIntervals(
            uniqueKnots.filter((knot) => knot >= domain[0] && knot <= domain[1]),
            domain,
            adaptorDomain
        )
    }
    if (
        !hasSingleBsplineContinuityInterval(
            axis === 0 ? surface.uDegree : surface.vDegree,
            knots,
            domain[0],
            domain[1],
            axis === 0 ? surface.uPeriodic === true : surface.vPeriodic === true
        )
    ) {
        return uniqueKnots
    }

    const poleCount = axis === 0 ? surface.controlPoints.length : (surface.controlPoints[0]?.length ?? 0)
    const intervalCount = poleCount - 1
    if (intervalCount <= 1) {
        return domain.slice()
    }
    // The solver divides once and multiplies the rounded interval length by each integer index.
    const intervalLength = (range[1] - range[0]) / intervalCount
    return Array.from({ length: intervalCount - 1 }, (_, index) => range[0] + (index + 1) * intervalLength)
}

/**
 * Applies B-spline continuity intervals for the trimmed periodic adaptor made by shell assembly.
 * Its knot sequence continues across periods and its first/last entries are the
 * adaptor's exact bounds. The original basis interval alone omits later stations.
 * @param {number[]} knots Distinct knots of the underlying surface.
 * @param {number[]} domain Untrimmed periodic basis domain.
 * @param {number[]} trim New rectangular support's adaptor bounds.
 * @returns {number[]} Ordered CN interval endpoints.
 */
function buildPeriodicAdaptorIntervals(knots, domain, trim) {
    const period = domain[1] - domain[0]
    if (!(period > 0)) {
        return trim.slice()
    }
    const result = [trim[0]]
    const firstPeriod = Math.floor((trim[0] - domain[0]) / period)
    const lastPeriod = Math.floor((trim[1] - domain[0]) / period)
    for (let turn = firstPeriod; turn <= lastPeriod; turn += 1) {
        for (const knot of knots.slice(0, -1)) {
            const value = knot + turn * period
            // Cap the endpoint knot proximity test at the parameter tolerance.
            if (value > trim[0] + 1e-9 && value < trim[1] - 1e-9) {
                result.push(value)
            }
        }
    }
    result.push(trim[1])
    return result
}

/**
 * Tests whether the continuity grid needs further subdivision.
 *
 * Every nonzero surface normal estimation status requests midpoints in both axes. The status-zero
 * branch uses absolute working-unit linear tolerance on first derivative tangents and their cross product, rather
 * than a normal threshold relative to another point on the support.
 *
 * @param {object} surface B-spline support descriptor.
 * @param {number[][]} [intervals] U/V arrays, or support knots for existing callers.
 * @param {number} [workingScale=1] Source-to-working-unit scale.
 * @returns {boolean} Whether the solver inserts every adjacent interval midpoint.
 */
export function shouldSplitBsplineContinuityIntervals(surface, intervals, workingScale = 1) {
    const [uParams, vParams] = intervals ?? [
        collectUniqueSurfaceKnots(surface?.uKnotVector),
        collectUniqueSurfaceKnots(surface?.vKnotVector)
    ]
    for (const uParam of uParams) {
        for (const vParam of vParams) {
            if (
                Number.isFinite(uParam) &&
                Number.isFinite(vParam) &&
                !evaluateBsplineRegularNormal(surface, [uParam, vParam], workingScale)
            ) {
                return true
            }
        }
    }
    return false
}

/**
 * Collects the finite support knot values in ascending parameter order.
 * @param {unknown} knots Knots used by the operation.
 * @returns {unknown} Value produced by the current unique surface knots.
 */
function collectUniqueSurfaceKnots(knots) {
    return [...new Set((knots ?? []).filter(Number.isFinite))].sort((left, right) => left - right)
}
