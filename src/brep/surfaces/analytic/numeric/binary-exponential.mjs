import { STEP, REST, COEFFICIENTS, OCTAVE } from './exponential-data.mjs'

const [quadratic, cubic, quartic, quintic] = COEFFICIENTS
const smallestNormal = 2 ** -1022

/**
 * Rounds significand * (1 + increment) on the subnormal grid. Measured in
 * smallest-normal units one output step is 2^-52. Adding one aligns the
 * rounding grid with that spacing. Keep the sum's residual across this shift.
 * @param {number} significand Scale in units of the smallest normal number.
 * @param {number} increment Relative correction, with magnitude below 0.003.
 * @returns {number} Nonnegative result, including zero on underflow.
 */
function roundSubnormal(significand, increment) {
    const change = significand * increment
    const center = significand + change
    const remainder = significand - center + change
    const shifted = 1 + center
    const correction = 1 - shifted + center + remainder
    return (shifted + correction - 1) * smallestNormal
}

/**
 * Evaluates the natural exponential. Splitting each binary octave into 128 parts
 * leaves at most half a step for the polynomial. Subtract the exact leading
 * product before applying the low part of ln(2)/128.
 * @param {number} x Natural exponent, including exceptional IEEE values.
 * @param {number} [low=0] Trailing bits of the exponent, as supplied by the power function.
 * @returns {number} Exponential rounded to binary64, including zero, Infinity and NaN.
 */
export function naturalExponential(x, low = 0) {
    if (x > 710) {
        return Infinity
    }
    if (x < -746) {
        return 0
    }
    if (Number.isNaN(x)) {
        return NaN
    }

    // Round halfway products to the even cell. Adjacent cells approximate the
    // same exponential but can differ by one binary64 step at their boundary.
    const position = x * (128 / Math.LN2)
    const nearest = Math.round(position)
    const index = nearest % 2 !== 0 && nearest - position === 0.5 ? nearest - 1 : nearest
    const remainder = x - index * STEP - index * REST
    return scaledExponential(index, remainder + low)
}

/**
 * Reconstructs 2^(index/128) * exp(reduced). A power can supply its reduced
 * logarithm directly, preserving precision when it lies near a power of two.
 * @param {number} index Nearest 1/128-octave index for a natural exponent in [-746, 710].
 * @param {number} reduced Signed residual in natural logarithm units, at most half a step.
 * @returns {number} Nonnegative exponential, including zero on underflow and Infinity on overflow.
 */
export function scaledExponential(index, reduced) {
    const octave = Math.floor(index / 128)
    const [factor, error] = OCTAVE[index - 128 * octave]
    const square = reduced * reduced
    const lower = square * (quadratic + reduced * cubic)
    const upper = square * square * (quartic + reduced * quintic)
    const delta = error + reduced + lower + upper

    if (octave < -1022 || (octave === -1022 && factor === 1 && delta < 0)) {
        return roundSubnormal(factor * 2 ** (octave + 1022), delta)
    }
    const mantissa = factor + factor * delta
    // At the last octave the reduced mantissa may fall just below one.
    if (octave === 1024) {
        return mantissa * 2 * 2 ** 1023
    }
    return mantissa * 2 ** octave
}
