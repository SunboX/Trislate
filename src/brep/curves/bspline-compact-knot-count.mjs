/**
 * Counts distinct knots for sampling. Periodic evaluation extends the knot vector
 * beyond the basis domain, but those repeated spans must not add samples.
 * @param {object} curve B-spline adaptor descriptor.
 * @returns {number} Count of distinct knots in the basis domain.
 */
export function bsplineCompactKnotCount(curve) {
    const knots = new Set(curve.knotVector)
    if (curve.periodic !== true || !Array.isArray(curve.domain)) {
        return knots.size
    }
    let count = 0
    for (const knot of knots) {
        if (knot >= curve.domain[0] && knot <= curve.domain[1]) {
            count += 1
        }
    }
    return count
}
