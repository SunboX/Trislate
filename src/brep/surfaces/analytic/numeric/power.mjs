import { naturalExponential } from './elementary-functions.mjs'
import { CENTERS, LOG_TWO, START } from './power-centers.mjs'

// Power correction coefficients and compatible rounding sequence from Arm's
// musl pow_data.c and pow.c, as used in version 0.0.89.
// Copyright (c) 2018, Arm Limited.
// SPDX-License-Identifier: MIT
// See LICENSES/MIT.txt.

/** Real powers used when extracting roots of the cubic in ellipse extremum isolation. */
export class RealPower {
    static #parts = new DataView(new ArrayBuffer(8))
    static #correction = [
        -0.6666666666666679, 0.5000000000000007, 0.7999999995323976, -0.6666666663487739, -1.142909628459501, 1.0000415263675542
    ]

    /**
     * Computes the real power with the signed-zero and infinity conventions of the geometry runtime.
     *
     * @param {number} base Signed real base, possibly zero, infinite or NaN.
     * @param {number} exponent Real exponent, possibly infinite or NaN.
     * @returns {number} Real result, signed zero or infinity on range limits, or NaN outside the domain.
     */
    static evaluate(base, exponent) {
        if (exponent === 0 || base === 1) {
            return 1
        }
        if (Number.isNaN(base) || Number.isNaN(exponent)) {
            return NaN
        }
        if (base < 0 && Number.isFinite(base) && Number.isFinite(exponent) && !Number.isInteger(exponent)) {
            return NaN
        }

        const magnitude = Math.abs(base)
        const negative = (base < 0 || Object.is(base, -0)) && Math.abs(exponent % 2) === 1
        const sign = negative ? -1 : 1
        if (magnitude === 1) {
            return sign
        }

        // Even the closest binary64 neighbor of one has |log(x)| >= 2^-53.
        // At |y| >= 2^64 the product therefore lies beyond both limits of exp.
        if (magnitude === 0 || magnitude === Infinity || Math.abs(exponent) >= 2 ** 64) {
            const grows = (magnitude > 1) === (exponent > 0)
            return sign * (grows ? Infinity : 0)
        }

        // For finite positive x, |log(x)| < 745. Here |y log(x)| is less than
        // 2^-54, half the smaller of the two gaps on either side of one.
        if (Math.abs(exponent) <= 2 ** -64) {
            return 1
        }
        return sign * RealPower.#positive(magnitude, exponent)
    }

    /**
     * Splits the factors of exponent * log(magnitude) into an exact leading
     * product of two 26-bit numbers and a separately accumulated remainder.
     * @param {number} magnitude Positive finite base distinct from one.
     * @param {number} exponent Finite exponent with magnitude between 2^-64 and 2^64.
     * @returns {number} Nonnegative power, including overflow and underflow.
     */
    static #positive(magnitude, exponent) {
        const [logarithm, residual] = RealPower.#logarithm(magnitude)
        const left = RealPower.#leading(exponent)
        const right = RealPower.#leading(logarithm)
        const main = left * right
        if (Math.abs(main) < 2 ** -54) {
            return 1
        }
        const rest = (exponent - left) * right + exponent * (logarithm - right + residual)
        return naturalExponential(main, rest)
    }

    /**
     * Keeps the leading 26 significant bits for an exact product in binary64.
     * @param {number} value Normal finite number of either sign.
     * @returns {number} Input truncated toward zero by dropping 27 fraction bits.
     */
    static #leading(value) {
        const parts = RealPower.#parts
        parts.setFloat64(0, value)
        parts.setUint32(4, parts.getUint32(4) & 0xf8000000)
        return parts.getFloat64(0)
    }

    /**
     * Decomposes x into 2^k * z, with z in [START, 2 * START), and picks
     * a reciprocal q for the interval containing z. The identity
     * ln(x) = k ln(2) - ln(q) + ln(1 + r), r = z q - 1, keeps |r| below 0.006.
     * @param {number} magnitude Positive finite base distinct from one.
     * @returns {[number, number]} Rounded natural logarithm and its residual.
     */
    static #logarithm(magnitude) {
        const parts = RealPower.#parts
        const shift = magnitude < 2 ** -1022 ? 52 : 0
        parts.setFloat64(0, magnitude * 2 ** shift)
        const word = parts.getUint32(0)
        const exponent = (word >>> 20) - 1023 - shift
        parts.setUint32(0, (word & 0xfffff) | (1023 << 20))
        const mantissa = parts.getFloat64(0)

        // The fraction starts a new octave at 2 * START. Intervals below
        // this boundary belong to the upper end of the preceding octave.
        const cell = Math.floor((mantissa - 2 * START) * 128)
        const index = cell < 0 ? cell + 128 : cell
        const k = cell < 0 ? exponent : exponent + 1
        const z = cell < 0 ? mantissa : mantissa / 2
        const [q, center, centerError] = CENTERS[index]

        // Round z to 21 significant bits. This makes the product by q exact,
        // along with the square of the leading part of z q - 1.
        const scale = cell < 0 ? 2 ** 20 : 2 ** 21
        const rounded = Math.round(z * scale) / scale
        const major = rounded * q - 1
        const minor = (z - rounded) * q
        const r = major + minor

        const origin = k * LOG_TWO[0] + center
        const linear = origin + r
        const square = -0.5 * major * major
        const total = linear + square

        // Add rounding residuals in the same order as the Cardano solver.
        // The difference of squares accounts for the discarded part of z.
        let error = k * LOG_TWO[1] + centerError
        error += origin - linear + r
        error -= 0.5 * minor * (major + r)
        error += linear - total + square
        error += RealPower.#higherTerms(r)
        const result = total + error
        return [result, total - result + error]
    }

    /**
     * Evaluates the terms of degree three through eight in the approximation
     * of ln(1 + r) using pairs of coefficients in powers of -r²/2.
     * @param {number} r Relative distance from the logarithm center.
     * @returns {number} Correction to the linear and quadratic terms.
     */
    static #higherTerms(r) {
        const coefficients = RealPower.#correction
        const square = -0.5 * r * r
        let result = 0
        for (let index = coefficients.length - 2; index >= 0; index -= 2) {
            result = coefficients[index] + r * coefficients[index + 1] + square * result
        }
        return square * r * result
    }
}
