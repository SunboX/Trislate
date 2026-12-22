/**
 * Tests whether a B-spline isoline has one continuity interval.
 *
 * Continuity orders above C3 share the CN classification. A nonperiodic
 * curve in this class has a single interval, so the NURBS range splitter
 * subdivides it by pole count even if it has interior knots.
 *
 * @param {number} degree Iso-curve degree.
 * @param {number[]} knotVector Full knot vector including multiplicities.
 * @param {number} first Trimmed first parameter.
 * @param {number} last Trimmed last parameter.
 * @param {boolean} periodic Whether the iso curve is periodic.
 * @returns {boolean} Whether the solver takes the single-interval branch.
 */
export function hasSingleBsplineContinuityInterval(degree, knotVector, first, last, periodic) {
    const multiplicities = new Map()
    for (const knot of knotVector ?? []) {
        // A periodic knot vector includes values outside the basis domain for
        // evaluation. Ignore these neighboring periods when finding continuity
        // breaks in the stored domain.
        if (periodic && (knot < first || knot > last)) {
            continue
        }
        multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
    }
    if (multiplicities.size <= 2) {
        return true
    }
    if (periodic) {
        return false
    }
    // Local continuity advances a trim endpoint lying within parameter tolerance of the next knot,
    // and excludes the knot at the other endpoint before measuring interior multiplicity.
    const parameterResolution = 1e-9
    let maximumMultiplicity = 0
    for (const [knot, multiplicity] of multiplicities) {
        if (knot > first + parameterResolution && knot < last - parameterResolution) {
            maximumMultiplicity = Math.max(maximumMultiplicity, multiplicity)
        }
    }
    return maximumMultiplicity === 0 || degree - maximumMultiplicity > 3
}
