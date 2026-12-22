import { PI_TAIL, SHALLOW, SHALLOW_TAIL, STEEP, STEEP_TAIL } from './arctangent-data.mjs'
import { ATAN } from './circular-coefficients.mjs'

/**
 * Restores a rotated direction from the tangent of its small residual angle.
 * The nonlinear terms and the low part of the rotation are combined first
 * to keep their contribution when the slope nearly equals a rotation slope.
 *
 * @param {number} tangent Reduced slope in [-7/16, 7/16].
 * @param {number} rotation Nearest binary64 value of the rotation in radians.
 * @param {number} tail Difference between the exact rotation and its rounded value.
 * @returns {number} Sum of the rotation and atan(tangent), in radians.
 */
function restoreAngle(tangent, rotation, tail) {
    const square = tangent * tangent
    // The odd number of terms in P(t²) starts and ends with a positive
    // coefficient in atan(t) ≈ t - t³ P(t²). Evaluate each sign separately
    // in powers of t⁴ to postpone cancellation until the final sum.
    const fourth = square * square
    let positive = ATAN[ATAN.length - 1]
    let negative = 0
    for (let i = ATAN.length - 2; i > 0; i -= 2) {
        positive = ATAN[i - 1] + fourth * positive
        negative = ATAN[i] + fourth * negative
    }
    const correction = tangent * (square * positive + fourth * negative)
    return rotation + (tangent + (tail - correction))
}

/**
 * Rotates a nonnegative slope toward the positive horizontal axis. For a pivot
 * slope p the new slope is (x - p) / (1 + p x). The dyadic interval boundaries
 * preserve the direction rounding of the reference surface projections.
 * Between the outer intervals the absolute reduced slopes are bounded by
 * 6/43, 5/27 and 30/149 respectively. Above 39/16 the reciprocal is below 7/16.
 *
 * @param {number} x Nonnegative slope, including positive infinity.
 * @returns {number} Direction in [0, π/2] radians, or NaN for NaN.
 */
function positiveAngle(x) {
    if (x < 7 / 16) {
        return restoreAngle(x, 0, 0)
    }
    if (x < 11 / 16) {
        return restoreAngle((2 * x - 1) / (2 + x), SHALLOW, SHALLOW_TAIL)
    }
    if (x < 19 / 16) {
        return restoreAngle((x - 1) / (x + 1), Math.PI / 4, PI_TAIL / 4)
    }
    if (x < 39 / 16) {
        return restoreAngle((2 * x - 3) / (2 + 3 * x), STEEP, STEEP_TAIL)
    }
    return restoreAngle(-1 / x, Math.PI / 2, PI_TAIL / 2)
}

/**
 * Converts a signed slope to its principal angle, retaining both signs of zero.
 *
 * @param {number} x Tangent of the angle, including infinite slopes.
 * @returns {number} Angle in [-π/2, π/2] radians, or NaN for NaN.
 */
export function atan(x) {
    if (x === 0) {
        return x
    }
    return x < 0 ? -positiveAngle(-x) : positiveAngle(x)
}

/**
 * Computes a signed polar angle. On the horizontal axis the sign of y selects
 * the side of the branch cut, including for the four combinations of signed zeros.
 *
 * @param {number} y Vertical component of the direction.
 * @param {number} x Horizontal component of the direction.
 * @returns {number} Angle in [-π, π] radians, or NaN if either component is NaN.
 */
export function atan2(y, x) {
    if (Number.isNaN(x) || Number.isNaN(y)) {
        return NaN
    }
    const horizontal = Math.abs(x)
    const vertical = Math.abs(y)
    let angle
    if (vertical === 0) {
        angle = x < 0 || Object.is(x, -0) ? Math.PI : 0
    } else if (vertical === Infinity && horizontal === Infinity) {
        angle = x < 0 ? (3 * Math.PI) / 4 : Math.PI / 4
    } else if (horizontal === 0 || vertical === Infinity) {
        angle = Math.PI / 2
    } else {
        const acute = positiveAngle(vertical / horizontal)
        angle = x < 0 ? Math.PI - (acute - PI_TAIL) : acute
    }
    return y < 0 || Object.is(y, -0) ? -angle : angle
}
