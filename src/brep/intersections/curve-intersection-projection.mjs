import { bsplineCompactKnotCount } from '../curves/bspline-compact-knot-count.mjs'
import { createPlanarCurveExtremaFunction } from '../planar/geometry/curve-extrema-function.mjs'
import { solveScalarFunctionRoot } from '../numeric/scalar-function-root.mjs'

/**
 * Locates a tangent-zone endpoint and refines it by projection onto a 2D curve.
 * The initial lattice excludes its last point. Refine the chosen parameter by
 * searching the full adaptor domain for a local minimum of the distance.
 *
 * @param {object} curve Curve adaptor exposing value and derivatives.
 * @param {number[]} point Target UV point.
 * @param {number} lower Initial search lower bound.
 * @param {number} upper Initial search upper bound.
 * @param {boolean} [compactKnots=true] Use the compact periodic basis knot count.
 * @returns {number} Ordered locally projected parameter or its locator seed.
 */
export function projectPlanarCurveParameter(curve, point, lower, upper, compactKnots = true) {
    const count = resolveLocatorSampleCount(curve, compactKnots)
    const domainLower = Math.min(...curve.domain)
    const domainUpper = Math.max(...curve.domain)
    const first = Math.min(lower, upper)
    const last = Math.max(lower, upper)
    lower = first < domainLower - Number.EPSILON ? domainLower : first
    upper = last > domainUpper + Number.EPSILON ? domainUpper : last
    const step = (upper - lower) / (count - 1)
    let parameter = lower
    let seed = 0
    let minimum = Number.MAX_VALUE
    for (let index = 1; index < count; index += 1) {
        const sample = curve.value(parameter)
        const x = sample[0] - point[0]
        const y = sample[1] - point[1]
        const distance = x * x + y * y
        if (distance < minimum) {
            minimum = distance
            seed = parameter
        }
        parameter += step
    }
    // The search uses one full-domain projection attempt. A failed
    // full-domain root returns the lattice seed without searching adjacent spans.
    const extrema = createPlanarCurveExtremaFunction(curve, point)
    const root = solveScalarFunctionRoot(extrema, seed, curve.domain)
    if (root === null) {
        return seed
    }
    // The scalar solver captures the state before evaluating the residual at the final root. The
    // extrema parameter therefore follows the retained function evaluation state.
    const parameterOnCurve = extrema.parameter
    const final = extrema.values(parameterOnCurve)
    return final && Math.abs(final.value) < 1e-7 && final.derivative > 0 ? parameterOnCurve : seed
}

/**
 * Resolves the untrimmed 2D curve adaptor sample count used by the point locator.
 * @param {object} curve Curve descriptor with the parameterization used by this operation with `basisCurve`, `domain`, `controlPoints`.
 * @param {boolean} [compactKnots=true] Whether to compact knots.
 * @returns {2|number|20} Locator sample count.
 */
function resolveLocatorSampleCount(curve, compactKnots = true) {
    if (curve.type === 'line') {
        return 2
    }
    if (curve.type === 'bezier_curve') {
        return Math.min(300, 3 + curve.controlPoints.length)
    }
    if (curve.type === 'offset_curve' || curve.type === 'trimmed_curve') {
        return Math.max(20, curve.basisCurve ? resolveLocatorSampleCount(curve.basisCurve) : 20)
    }
    if (curve.type === 'bspline_curve') {
        return Math.max(
            2,
            Math.min(300, (compactKnots ? bsplineCompactKnotCount(curve) : new Set(curve.knotVector).size) * curve.degree)
        )
    }
    if (curve.type === 'circle' && curve.radius > 1) {
        return Math.max(20, Math.trunc((curve.domain[1] - curve.domain[0]) / 0.283079))
    }
    return 20
}
