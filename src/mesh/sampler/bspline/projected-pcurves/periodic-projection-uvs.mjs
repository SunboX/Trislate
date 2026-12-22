import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'

/**
 * Finds the nearest periodic translation, retaining half-period ties.
 * @param {number} value Coordinate to place.
 * @param {number} target Desired period center.
 * @param {number} period Parameter period.
 * @returns {number} Whole-period translation.
 */
export function adjustProjectedParameterByPeriod(value, target, period) {
    const difference = value - target
    const distance = Math.abs(difference)
    const size = Math.abs(period)
    if (distance <= 0.5 * size) {
        return 0
    }
    if (size < 1e-100) {
        return difference
    }
    return (difference > 0 ? -size : size) * Math.floor(distance / size + 0.5)
}

/**
 * Unwraps one directed projected pcurve walk without re-centering its full-period branch.
 *
 * The solver stores the projected interpolation sequence in source-parameter order. For a closed
 * curve that traverses an entire periodic axis, minimizing the final axis span can move the branch
 * cut through a pole and corrupt the interpolated pcurve. Neighbor-to-neighbor unwrapping retains
 * the endpoint branch chosen by the projection walk and therefore the traversal direction.
 *
 * @param {{uv: number[]}[]} samples Ordered projected pcurve samples.
 * @param {boolean[]} periodicAxes Periodicity flags for each UV axis.
 * @returns {number[][]} Direction-preserving unwrapped UVs.
 */
export function unwrapProjectedPeriodicAnalyticPcurveUvs(samples, periodicAxes) {
    const uvs = samples.map((sample) => sample.uv.slice())
    for (let index = 1; index < uvs.length; index += 1) {
        for (let axis = 0; axis < periodicAxes.length; axis += 1) {
            if (!periodicAxes[axis]) {
                continue
            }
            const previous = uvs[index - 1][axis]
            const current = uvs[index][axis]
            if (Math.abs(current - previous) > Math.PI) {
                // Reconstruct the period from the interval bounds. Using a fixed 2π can
                // change the last bits at the closing seam.
                uvs[index][axis] = AnalyticPcurveProjection.computedInPeriod(current, previous - Math.PI, previous + Math.PI)
            }
        }
    }
    return uvs
}
