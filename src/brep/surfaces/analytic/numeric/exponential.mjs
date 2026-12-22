import { naturalExponential } from './binary-exponential.mjs'
import { LOG_TWO, LOG_TWO_TAIL, COTH, SHIFT } from './exponential-data.mjs'

/** Scalar exponential functions for hyperbola coordinates, tangents and curvature. */
export class Exponential {
    // Use the leading 21 significant bits of ln(2) for the comparison intervals.
    // This puts the overflow transition on the safe side of ln(MAX_VALUE).
    static #unit = Math.floor(Math.LN2 * 2 ** 21) / 2 ** 21
    static #overflow = 1024 * Exponential.#unit

    /**
     * Evaluates the natural exponential in the same arithmetic as real powers.
     * @param {number} x Dimensionless exponent.
     * @returns {number} e^x, with zero on underflow, positive infinity on overflow and NaN for NaN.
     */
    static exp(x) {
        return naturalExponential(x)
    }

    /**
     * Computes e^(r+offset) - 1 - r without subtracting nearly equal values.
     * @param {number} r Reduced argument near the interval [-ln(2)/2, ln(2)/2].
     * @param {number} offset Low part lost when rounding the reduced argument to binary64.
     * @returns {number} Quadratic and higher terms, including the reduction correction.
     */
    static #tail(r, offset) {
        // With u = r/2 and t = u², approximate the smooth even function
        // Q(t) = 3 (u coth(u) - 1) / t. Its removable singularity at zero has limit 1.
        const u = r / 2
        const t = u * u
        const terms = COTH
        let q = terms[terms.length - 1]
        for (let i = terms.length - 2; i >= 0; i--) {
            q = terms[i] + t * q
        }

        // e^r - 1 = r / (1 - u + t Q/3). Extract r and r²/2 analytically
        // before division, so rounding in the quotient only affects the cubic term.
        const slope = 3 - u * q
        const cubicRatio = (slope - q) / (6 - r * slope)
        const squareTerm = 2 * t
        return squareTerm + (r * (squareTerm * cubicRatio + offset) + offset)
    }

    /**
     * Evaluates e^x - 1 while retaining the significant digits for arguments near zero.
     * @param {number} x Dimensionless exponent.
     * @returns {number} Exponential minus one, preserving signed zero and NaN, saturating at -1 and positive infinity.
     */
    static expm1(x) {
        if (x <= -54 * Math.LN2) {
            return -1
        }
        if (x > 1024 * Math.LN2) {
            return Infinity
        }
        if (Number.isNaN(x) || Math.abs(x) < 2 ** -54) {
            return x
        }

        // Leave the entire comparison interval containing ln(2)/2 unreduced.
        const directLimit = Exponential.#unit / 2 + 2 ** -22
        const k = Math.abs(x) < directLimit ? 0 : Math.trunc(x * Math.LOG2E + Math.sign(x) / 2)
        const head = x - k * LOG_TWO
        const correction = k * LOG_TWO_TAIL
        const r = head - correction
        const tail = Exponential.#tail(r, head - r - correction)

        // Reconstruct 2^k (1 + r + tail) - 1. When r cancels more than half of
        // 1 - 2^-k, do that exact subtraction before adding the smaller tail.
        if (k === 1 && r < -0.25) {
            return 2 * (0.5 + r + tail)
        }
        if (k >= -1 && k < 20) {
            return 2 ** k * (1 - 2 ** -k + (r + tail))
        }
        // Small unit corrections fit into the tail. Beyond 56 bits, subtracting
        // one after scaling is already immaterial to the rounded result.
        if (k >= 20 && k <= 56) {
            return 2 ** k * (1 + (r + (tail - 2 ** -k)))
        }
        const significand = 1 + (r + tail)
        if (k === 1024) {
            return 2 ** 1023 * significand * 2
        }
        return 2 ** k * significand - 1
    }

    /**
     * Evaluates the dominant exponential term near the binary64 overflow boundary.
     * @param {number} magnitude Absolute hyperbola parameter at or above the overflow transition.
     * @returns {number} e^magnitude / 2, possibly positive infinity.
     */
    static #dominant(magnitude) {
        // The reciprocal term is far smaller than an ulp here. Subtract an
        // accurately representable multiple of ln(2) and rescale in exact stages.
        const scale = 2 ** ((SHIFT - 1) / 2)
        return Exponential.exp(magnitude - SHIFT * Math.LN2) * scale * scale
    }

    /**
     * Computes the even hyperbolic coordinate.
     * @param {number} x Signed, dimensionless hyperbola parameter.
     * @returns {number} Hyperbolic cosine, positive infinity on overflow and NaN for NaN.
     */
    static cosh(x) {
        const magnitude = Math.abs(x)
        if (magnitude < Exponential.#unit) {
            // Express cosh(x)-1 in terms of the small increment of exp(|x|).
            const increment = Exponential.expm1(magnitude)
            return 1 + (increment * increment) / (2 * (1 + increment))
        }
        if (magnitude >= Exponential.#overflow) {
            return Exponential.#dominant(magnitude)
        }
        const value = Exponential.exp(magnitude)
        return (value + 1 / value) / 2
    }

    /**
     * Computes the odd hyperbolic coordinate.
     * @param {number} x Signed, dimensionless hyperbola parameter.
     * @returns {number} Hyperbolic sine preserving signed zero, infinities and NaN.
     */
    static sinh(x) {
        const magnitude = Math.abs(x)
        // The cubic term is smaller than half an ulp for these arguments.
        if (magnitude < 2 ** -26) {
            return x
        }
        if (magnitude >= Exponential.#overflow) {
            return Math.sign(x) * Exponential.#dominant(magnitude)
        }
        // Both forms eliminate cancellation between e^x and e^-x. Switch to
        // the bounded fraction before the squared increment grows large.
        const increment = Exponential.expm1(magnitude)
        if (magnitude < 1) {
            return Math.sign(x) * (increment - (increment * increment) / (2 * (1 + increment)))
        }
        const fraction = increment / (1 + increment)
        return Math.sign(x) * ((increment + fraction) / 2)
    }
}
