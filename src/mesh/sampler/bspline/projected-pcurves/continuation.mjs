/**
 * Reports whether the solver abandons continuation beside a C0 B-spline knot.
 *
 * If the seed lies within linear tolerance of a knot on a C0 axis, restart with
 * an independent point projection. This avoids a Newton step across a derivative
 * discontinuity.
 *
 * The check runs once per continuation sample, so it reads the descriptor fields directly and scans
 * the multiplicity and knot arrays by index instead of building per-call axis records and slices.
 *
 * @param {{uDegree?: number, vDegree?: number, uKnots?: ArrayLike<number>, vKnots?: ArrayLike<number>,
 *     uMultiplicities?: ArrayLike<number>, vMultiplicities?: ArrayLike<number>}|null|undefined} surface
 *     Hosting B-spline surface descriptor. It is read only.
 * @param {number[]|null} previousUv Retained continuation seed. It is read only.
 * @returns {boolean} `true` when the next point must use the global projector.
 */
export function shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(surface, previousUv) {
    if (!Array.isArray(previousUv) || previousUv.length < 2) {
        return false
    }

    // Both axes are read before either is tested, in U-then-V field order.
    const uValue = previousUv[0]
    const uDegree = surface?.uDegree
    const uKnots = surface?.uKnots
    const uMultiplicities = surface?.uMultiplicities
    const vValue = previousUv[1]
    const vDegree = surface?.vDegree
    const vKnots = surface?.vKnots
    const vMultiplicities = surface?.vMultiplicities

    return isSeedOnC0AxisKnot(uValue, uDegree, uKnots, uMultiplicities) || isSeedOnC0AxisKnot(vValue, vDegree, vKnots, vMultiplicities)
}

/**
 * Tests one parametric axis for a C0 interior knot and a retained seed lying on any knot of that axis.
 *
 * An interior knot whose multiplicity reaches the degree makes the axis C0. The first and last
 * multiplicities belong to the boundary knots and are skipped. Once the axis is C0, every knot,
 * boundary knots included, is compared with the seed using linear tolerance.
 *
 * @param {number} value Seed coordinate on this axis.
 * @param {number|null|undefined} degree Polynomial degree of this axis; missing or non-numeric values count as zero.
 * @param {ArrayLike<number>|null|undefined} knots Distinct knot values of this axis; missing means none.
 * @param {ArrayLike<number>|null|undefined} multiplicities Multiplicity per distinct knot; missing means none.
 * @returns {boolean} `true` when the axis is C0 and the seed is within coincidenceTolerance of one of its knots.
 */
function isSeedOnC0AxisKnot(value, degree, knots, multiplicities) {
    const axisDegree = Math.max(Number(degree) || 0, 0)
    let hasC0InteriorKnot = false
    if (multiplicities != null) {
        const interiorEnd = multiplicities.length - 1
        for (let index = 1; index < interiorEnd; index += 1) {
            if (Number(multiplicities[index]) >= axisDegree) {
                hasC0InteriorKnot = true
                break
            }
        }
    }
    if (!hasC0InteriorKnot || knots == null) {
        return false
    }

    // Linear tolerance
    const coincidenceTolerance = 1e-7
    const knotCount = knots.length
    for (let index = 0; index < knotCount; index += 1) {
        if (Math.abs(Number(knots[index]) - value) < coincidenceTolerance) {
            return true
        }
    }

    return false
}
