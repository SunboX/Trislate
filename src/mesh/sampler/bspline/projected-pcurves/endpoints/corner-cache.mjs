// Chord fitting and corner projection use strict squared-distance tests.
// Squaring the binary64 value 1e-7 yields one ULP less than the decimal 1e-14.
export const SQUARED_LINEAR_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7

/**
 * Resolves the clamped surface-corner cache used before global projection.
 *
 * Cache only corners where the boundary multiplicity on each axis is at least
 * the corresponding degree plus one. The corner pole supplies the 3D position,
 * and its exact UV seeds the next projection. A point close to only one
 * non-periodic boundary keeps the residual from the extrema search.
 *
 * @param {object} surface Hosting B-spline surface descriptor in working units.
 * @param {number[]} point Source curve point in working units.
 * @param {number|undefined} precision Projection tolerance in working units. Defaults to linear tolerance.
 * @returns {number[]|null} Exact corner UV or `null` when the cache does not own the point.
 * @private
 */
export function resolveBsplineSurfaceCornerProjection(surface, point, precision) {
    const uMultiplicities = surface?.uMultiplicities ?? []
    const vMultiplicities = surface?.vMultiplicities ?? []
    const uClamped = [
        Number(uMultiplicities[0]) >= Number(surface?.uDegree) + 1,
        Number(uMultiplicities.at(-1)) >= Number(surface?.uDegree) + 1
    ]
    const vClamped = [
        Number(vMultiplicities[0]) >= Number(surface?.vDegree) + 1,
        Number(vMultiplicities.at(-1)) >= Number(surface?.vDegree) + 1
    ]
    let toleranceSquared = (Number(precision) || 1e-7) ** 2
    if (toleranceSquared > 1 || toleranceSquared < SQUARED_LINEAR_COINCIDENCE_TOLERANCE) {
        toleranceSquared = SQUARED_LINEAR_COINCIDENCE_TOLERANCE
    }

    for (let vSide = 0; vSide < 2; vSide += 1) {
        if (!vClamped[vSide]) {
            continue
        }
        for (let uSide = 0; uSide < 2; uSide += 1) {
            if (!uClamped[uSide]) {
                continue
            }
            const uv = [surface.uDomain[uSide], surface.vDomain[vSide]]
            const uPoleIndex = uSide === 0 ? 0 : surface.controlPoints.length - 1
            const vPoleIndex = vSide === 0 ? 0 : surface.controlPoints[uPoleIndex].length - 1
            const corner = surface.controlPoints[uPoleIndex][vPoleIndex]
            const distanceSquared =
                (corner[0] - point[0]) * (corner[0] - point[0]) +
                (corner[1] - point[1]) * (corner[1] - point[1]) +
                (corner[2] - point[2]) * (corner[2] - point[2])
            if (distanceSquared < toleranceSquared) {
                return uv
            }
        }
    }

    return null
}
