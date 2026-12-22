import { findLineFunctionAllRoots } from '../numeric/line-function-all-roots.mjs'
import { createPlanarBsplineAdaptor } from '../planar/geometry/bspline-adaptor.mjs'

/**
 * Intersects a monotone spline with a vertical line using its implicit equation.
 * A monotone polynomial control coordinate has at most one crossing. Its sampled
 * null-interval check routes the remaining work to the scalar root solver.
 * Other curve structures retain the caller's complete intersection path.
 * @param {object} pcurve Stored polynomial B-spline pcurve and its complete basis.
 * @param {number[]} domain Requested intersection range.
 * @param {number} coordinate Vertical line U.
 * @returns {number[]|null} Crossing parameters, or null outside this branch.
 */
export function intersectMonotonePcurveWithVerticalLine(pcurve, domain, coordinate) {
    return intersectMonotonePcurveWithLine(pcurve, domain, { origin: [coordinate, 0], direction: [0, 1] })
}

/**
 * Intersects a parametric curve with an implicit straight line.
 * The signed line coefficients and complete curve adaptor survive every root
 * evaluation, including a reversed line's residual sign.
 * @param {object} pcurve Polynomial B-spline pcurve.
 * @param {number[]} domain Retained edge range.
 * @param {object} line Normalized line origin and direction.
 * @param {object} [options={}] Retained adaptor, tolerance and interval callback.
 * @returns {number[]|null} Curve parameters, or null outside the monotone branch.
 */
export function intersectMonotonePcurveWithLine(pcurve, domain, line, options = {}) {
    if (pcurve.type !== 'bspline_curve' || pcurve.weights) {
        return null
    }
    const a = line.direction[1]
    const b = -line.direction[0]
    const c = -(a * line.origin[0] + b * line.origin[1])
    const coefficients = [a, b, c]
    const naturalSpan = pcurve.knotVector[pcurve.knotVector.length - pcurve.degree - 1] - pcurve.knotVector[pcurve.degree]
    // Below the parameter tolerance, use the fallback sample count.
    if (!(naturalSpan > 1e-9)) {
        return null
    }
    if (!options.allowNonMonotone) {
        const coordinates = pcurve.controlPoints.map((point) => a * point[0] + b * point[1] + c)
        const differences = coordinates.slice(1).map((value, index) => value - coordinates[index])
        if (!differences.every((value) => value > 0) && !differences.every((value) => value < 0)) {
            return null
        }
    }
    // The intersection solver treats each C1 interval separately,
    // retaining the original complete adaptor and its natural bounds.
    const multiplicities = new Map()
    for (const knot of pcurve.knotVector) {
        multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
    }
    const knots = [...multiplicities.keys()]
    const boundaries = [
        domain[0],
        ...knots.filter((knot) => knot > domain[0] && knot < domain[1] && multiplicities.get(knot) >= pcurve.degree),
        domain[1]
    ]
    const adaptor = options.adaptor ?? createPlanarBsplineAdaptor(pcurve, options.adaptorBounds ?? pcurve.domain)
    const intervals = []
    for (const [index, last] of boundaries.slice(1).entries()) {
        const interval = [boundaries[index], last]
        const endpoints = boundaries.length > 2 ? interval.map((parameter) => adaptor.value(parameter)) : options.endpoints
        const roots = intersectMonotoneInterval(pcurve, interval, coefficients, options, adaptor, knots.length)
        if (roots === null) {
            return null
        }
        options.onInterval?.(interval, roots.roots ?? roots, endpoints, adaptor, roots.intervals ?? [])
        intervals.push(roots.roots ?? roots)
    }
    const result = intervals.flat()
    const minimumStep = 1e-10 * (Math.abs(domain[0]) + Math.abs(domain[1]))
    return result
        .filter((parameter, index) => result.findIndex((value) => Math.abs(value - parameter) <= minimumStep) === index)
        .sort((a, b) => a - b)
}

/**
 * Finds near-zero intervals and isolated roots on one C1 interval of the stored basis.
 * @param {object} pcurve Polynomial B-spline pcurve.
 * @param {number[]} domain Interval parameter range.
 * @param {number[]} coefficients Signed implicit line coefficients.
 * @param {object} options Tolerance and adaptor bounds.
 * @param {object} adaptor Stateful curve adaptor.
 * @param {number} knotCount Compact basis knot count used by sample count.
 * @returns {{roots: number[], intervals: number[][]}|null} The solver solutions, or an unavailable null-interval branch.
 */
function intersectMonotoneInterval(pcurve, domain, coefficients, options, adaptor, knotCount) {
    const firstKnot = pcurve.knotVector[pcurve.degree]
    const lastKnot = pcurve.knotVector[pcurve.knotVector.length - pcurve.degree - 1]
    const adaptorBounds = options.adaptorBounds ?? [firstKnot, lastKnot]
    // Intersection sample count scales knot-count * degree by
    // the trimmed-to-natural parameter ratio and caps the count at 300.
    const count = Math.min(
        300,
        Math.max(
            pcurve.degree + 1,
            4,
            Math.trunc(((domain[1] - domain[0]) / (adaptorBounds[1] - adaptorBounds[0])) * (knotCount * pcurve.degree))
        )
    )
    /**
     * Evaluates implicit curve residual without constructing the unused derivative.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number} Value.
     */
    const value = (parameter) => {
        const point = adaptor.value(parameter)
        return coefficients[0] * point[0] + coefficients[1] * point[1] + coefficients[2]
    }
    /**
     * Evaluates implicit-line distance through adaptor point evaluation and its derivative independently.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {{ residual: number, derivative: number }} Value.
     */
    const evaluate = (parameter) => {
        const point = adaptor.value(parameter)
        const tangent = adaptor.derivatives(parameter, 1)[1]
        // For direction (0, 1), the implicit line coefficients are (1, -0, -U).
        // Their sign also controls bracketing at a sampled zero.
        const [a, b, c] = coefficients
        return { residual: a * point[0] + b * point[1] + c, derivative: a * tangent[0] + b * tangent[1] }
    }
    // Derive every point of the sample grid by multiplication and division, including the endpoints.
    const allRootParameters = Array.from(
        { length: count },
        (_, index) => ((count - index - 1) * domain[0] + index * domain[1]) / (count - 1)
    )
    const solutions = findLineFunctionAllRoots(
        evaluate,
        allRootParameters,
        Math.min(1e-10, (domain[1] - domain[0]) * 0.01),
        Math.max(options.intersectionTolerance ?? 1e-10, 1e-10),
        Math.max(options.coincidenceTolerance ?? 1e-10, 1e-10),
        value
    )
    if (solutions === null || (solutions.intervals.length && !options.allowIntervals)) {
        return null
    }
    return solutions
}
