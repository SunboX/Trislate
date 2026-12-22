/**
 * Applies global curve distance search's degree-one interval selection and interior-knot minimum.
 * The algorithm uses full knot spans and an if/else-if pair for the trimmed endpoints.
 * @param {object} curve Nonperiodic polynomial degree-one pcurve.
 * @param {number[]} point UV projection query.
 * @param {number[]} bounds Retained adaptor bounds.
 * @param {Function} sample Stateful point evaluation and squared-distance sampler.
 * @param {Function} search Shared stationary-distance root solver.
 * @param {number[][]} extrema Ordered extrema, mutated in insertion order.
 * @param {number} tolerance Curve parameter resolution.
 * @returns {void}
 */
export function collectLinearPlanarExtrema(curve, point, bounds, sample, search, extrema, tolerance) {
    const knots = [...new Set(curve.knotVector)]
    const [lower, upper] = bounds
    const knotTolerance = (upper - lower) * 1e-9
    let first = 0, last = knots.length - 1
    for (let index = 0; index < knots.length && lower >= knots[index] - knotTolerance; index += 1) {
        first = index
    }
    for (let index = knots.length - 1; index >= 0 && upper <= knots[index] + knotTolerance; index -= 1) {
        last = index
    }
    if (first === last) {
        first = 0
        last = 1
    }
    let nearest = null, previousDistance = Infinity
    for (let index = first; index < last; index += 1) {
        let a = knots[index], b = knots[index + 1]
        if (index === first) {
            a = lower
        } else if (index === last - 1) {
            b = upper
        }
        const start = sample(a), end = sample(b)
        // The chord dot products use only the stored two-dimensional offsets.
        const chord = start.point.map((value, axis) => value - end.point[axis])
        const firstDerivative = chord[0] * (start.point[0] - point[0]) + chord[1] * (start.point[1] - point[1])
        const lastDerivative = chord[0] * (end.point[0] - point[0]) + chord[1] * (end.point[1] - point[1])
        const firstDistance = index === first ? start.squared : previousDistance
        if (index !== first && (!nearest || firstDistance < nearest[3])) {
            nearest = [a, start.point[0], start.point[1], firstDistance]
        }
        previousDistance = end.squared
        if (Math.abs(firstDerivative) >= 1e100 || Math.abs(lastDerivative) >= 1e100) {
            continue
        }
        if (firstDerivative * lastDerivative <= 0 || Math.min(firstDistance, previousDistance) < 100 * (1e-7 * 1e-7) ||
            2 * Math.min(Math.abs(firstDerivative), Math.abs(lastDerivative)) < 1e-7) {
            search(a, b)
        }
    }
    if (nearest && extrema.every((entry) => nearest[3] < entry[3] && Math.abs(entry[0] - nearest[0]) > tolerance)) {
        extrema.push(nearest)
    }
}
