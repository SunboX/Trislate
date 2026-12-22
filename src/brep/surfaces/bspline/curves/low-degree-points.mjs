/**
 * Evaluates a point on a complete, contiguous degree-one or degree-two B-spline span.
 * B-spline evaluation reduces adjacent poles by X * P + (1 - X) * Q. The homogeneous
 * weight follows the same reduction, with a single division per ordinate at the end.
 * @param {import('./types.mjs').PointCurve} curve Source poles, expanded knots and optional weights.
 * @param {number} start First active pole. The local knot window starts at the next index.
 * @param {number} degree Effective degree, either one or two.
 * @param {boolean} rational Whether the active weights vary, as determined by B-spline evaluation setup.
 * @param {number} parameter Parameter already located in the requested span.
 * @returns {number[]} Independent Cartesian XYZ, including zero depth for planar poles.
 */
export function evaluateLowDegreePoint(curve, start, degree, rational, parameter) {
    const poles = curve.controlPoints
    const knots = curve.knotVector
    const a = poles[start]
    const b = poles[start + 1]
    // Add positive zero to Cartesian poles before blending to normalize signed zero.
    const aw = rational ? (curve.weights[start] ?? 1) : 1
    const ax = rational ? a[0] * aw : a[0] + 0
    const ay = rational ? a[1] * aw : a[1] + 0
    const az = rational ? (a[2] ?? 0) * aw : (a[2] ?? 0) + 0
    const bw = rational ? (curve.weights[start + 1] ?? 1) : 1
    const bx = rational ? b[0] * bw : b[0] + 0
    const by = rational ? b[1] * bw : b[1] + 0
    const bz = rational ? (b[2] ?? 0) * bw : (b[2] ?? 0) + 0

    const right = knots[start + degree + 1]
    const width = right - knots[start + 1]
    const leftScale = width === 0 ? 0 : (right - parameter) / width
    const rightScale = 1 - leftScale
    const x = ax * leftScale + rightScale * bx
    const y = ay * leftScale + rightScale * by
    const z = az * leftScale + rightScale * bz
    const weight = aw * leftScale + rightScale * bw
    if (degree === 1) {
        return rational ? [x / weight, y / weight, z / weight] : [x, y, z]
    }

    // The second pair advances both knot indices. The final reduction then
    // uses the inner two knots of the original four-knot window.
    const c = poles[start + 2]
    const cw = rational ? (curve.weights[start + 2] ?? 1) : 1
    const cx = rational ? c[0] * cw : c[0] + 0
    const cy = rational ? c[1] * cw : c[1] + 0
    const cz = rational ? (c[2] ?? 0) * cw : (c[2] ?? 0) + 0
    const nextRight = knots[start + 4]
    const innerLeft = knots[start + 2]
    const nextWidth = nextRight - innerLeft
    const nextLeftScale = nextWidth === 0 ? 0 : (nextRight - parameter) / nextWidth
    const nextRightScale = 1 - nextLeftScale
    const innerWidth = right - innerLeft
    const innerLeftScale = innerWidth === 0 ? 0 : (right - parameter) / innerWidth
    const innerRightScale = 1 - innerLeftScale
    const finalX = x * innerLeftScale + innerRightScale * (bx * nextLeftScale + nextRightScale * cx)
    const finalY = y * innerLeftScale + innerRightScale * (by * nextLeftScale + nextRightScale * cy)
    const finalZ = z * innerLeftScale + innerRightScale * (bz * nextLeftScale + nextRightScale * cz)
    if (!rational) {
        return [finalX, finalY, finalZ]
    }
    const finalWeight = weight * innerLeftScale + innerRightScale * (bw * nextLeftScale + nextRightScale * cw)
    return [finalX / finalWeight, finalY / finalWeight, finalZ / finalWeight]
}
