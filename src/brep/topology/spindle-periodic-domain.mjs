import { InverseTrigonometry } from '../surfaces/analytic/numeric/elementary-functions.mjs'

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

/**
 * Resolves missing seam repair's companion pole for a retained degenerate latitude.
 * Face repair uses phi=acos(-R/r), then selects phi or PI+phi from wire validation's
 * signed U winding. This range belongs to the repaired supporting face too.
 * @param {object} face Transferred face before missing-seam composition.
 * @param {object} surface Source torus.
 * @returns {object|null} Repaired rectangle and original latitude, or unsupported repair.
 */
export function resolveSpindlePeriodicDomain(face, surface) {
    if (face.spindlePeriodicDomain) {
        return face.spindlePeriodicDomain
    }
    if (!(surface.majorRadius < surface.minorRadius)) {
        return null
    }
    const edges = face.bounds.flatMap((bound) => bound.edges)
    if (!edges.length || edges.some((edge) => !edge.degeneratePeriodicPcurve)) {
        return null
    }
    const first = edges[0].degeneratePeriodicPcurve
    const startV = first.origin[1]
    if (edges.some((edge) => edge.degeneratePeriodicPcurve.origin[1] !== startV)) {
        return null
    }
    const delta = edges.reduce((sum, edge) => {
        const pcurve = edge.degeneratePeriodicPcurve
        return sum + pcurve.direction[0] * (pcurve.domain[1] - pcurve.domain[0]) * (edge.curveMatchesEdgeOrientation === false ? -1 : 1)
    }, 0)
    if (Math.abs(Math.abs(delta) - 2 * Math.PI) >= 0.1 * 2 * Math.PI) {
        return null
    }
    const mode = Math.sign(delta) * (face.sameSense === false ? -1 : 1) * (face.bounds[0].sameSense === false ? -1 : 1)
    const phi = InverseTrigonometry.acos(-surface.majorRadius / surface.minorRadius)
    const endV = mode > 0 ? Math.PI + phi : phi
    const cut = first.origin[0]
    // Wire midpoint calculation bounds the repaired wire, then
    // Patch face construction moves its pcurves into the nearest periodic patch.
    const period = 2 * Math.PI
    const middle = 0.5 * (Math.min(startV, endV) + Math.max(startV, endV))
    const difference = middle - period / 2
    const vShift =
        Math.abs(difference) <= period / 2 ? 0 : (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    return {
        cut, startV, endV, vShift,
        uMin: cut, uMax: cut + period,
        vMin: Math.min(startV, endV) + vShift,
        vMax: Math.max(startV, endV) + vShift
    }
}
