import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveSegmentedBsplineBounds } from './segmented-bspline-bounds.mjs'

/**
 * Applies 3D curve bounds for a transferred nonperiodic clamped supporting curve.
 * The retained topology access range is established before the curve's poles are placed.
 * Original tolerance units are converted once; bounds remain unenlarged because
 * the outer shape bounding box calculation replay retains the common 3D bounding box gap independently.
 * Unsupported basis structure keeps the existing bounding implementation.
 * @param {object} edge Transferred edge occurrence with its healed tolerance.
 * @param {object} curve Source-coordinate spline descriptor.
 * @param {object} placedCurve The same curve with already placed working poles.
 * @param {number} scale Source length to working length factor.
 * @param {object} options Projection precision and transfer caches.
 * @returns {{min: number[], max: number[]}|null} Support box or unsupported basis.
 */
export function resolveClampedBsplineSupport(edge, curve, placedCurve, scale, options) {
    const tolerance = edge.healedEdgeTolerance * scale
    if (!Number.isFinite(tolerance) || tolerance < 0 || curve.periodic === true) {
        return null
    }
    if (!Array.isArray(curve.knotVector) || !Array.isArray(curve.domain)) {
        return null
    }
    const knots = []
    const multiplicities = []
    for (const knot of curve.knotVector) {
        if (knots.at(-1) === knot) {
            multiplicities[multiplicities.length - 1] += 1
        } else {
            knots.push(knot)
            multiplicities.push(1)
        }
    }
    if (
        knots[0] !== curve.domain[0] || knots.at(-1) !== curve.domain[1] ||
        multiplicities[0] !== curve.degree + 1 || multiplicities.at(-1) !== curve.degree + 1
    ) {
        return null
    }
    const transferred = transferParametricEdge(edge, { ...options, lengthUnitScale: scale }, curve)
    const range = transferred.range
    if (!range?.every(Number.isFinite) || range.length !== 2 || range[0] >= range[1]) {
        return null
    }
    // B-spline curve's constructor checks adjacent weights against smallest positive normal double.
    // Its raw cache subsequently tests actual stored weights with exact inequality.
    const rational = curve.weights?.some(
        (weight, index) => index > 0 && Math.abs(weight - curve.weights[index - 1]) > 2.2250738585072014e-308
    )
    return resolveSegmentedBsplineBounds({
        degree: curve.degree, knots, multiplicities,
        controlPoints: placedCurve.controlPoints,
        weights: rational ? curve.weights : null
    }, range, tolerance)
}
