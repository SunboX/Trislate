import { PI_TAIL } from './arctangent-data.mjs'
import { ASIN_DENOMINATOR, ASIN_NUMERATOR } from './circular-coefficients.mjs'

/**
 * Recovers principal angles from direction components. The half-angle identity
 * cos(2a) = 1 - 2 sin(a)^2 keeps the approximation argument within [-1/2, 1/2].
 */
export class InverseTrigonometry {
    static #bits = new DataView(new ArrayBuffer(8))

    // The reference switches to direct subtraction near the pole at 39/40
    // using the leading 21 significant bits of the direction component.
    static #nearPole = InverseTrigonometry.#head(39 / 40)

    /**
     * Computes the principal arcsine, preserving the sign of zero.
     *
     * @param {number} sine Sine of the direction angle.
     * @returns {number} Radians in [-π/2, π/2], or NaN for inputs outside [-1, 1] or NaN.
     */
    static asin(sine) {
        const magnitude = Math.abs(sine)
        if (magnitude < 0.5) {
            return sine + InverseTrigonometry.#remainder(sine, sine * sine)
        }

        const square = (1 - magnitude) / 2
        const root = Math.sqrt(square)
        const remainder = InverseTrigonometry.#remainder(root, square)
        let angle
        if (magnitude >= InverseTrigonometry.#nearPole) {
            const complement = 2 * (root + remainder)
            angle = Math.PI / 2 - (complement - PI_TAIL / 2)
        } else {
            // Center the difference at π/4 so small terms are added before the final rounding.
            const head = InverseTrigonometry.#head(root)
            const tail = InverseTrigonometry.#rootTail(square, root, head)
            const correction = PI_TAIL / 2 - 2 * tail
            angle = Math.PI / 4 + (Math.PI / 4 - 2 * head + (correction - 2 * remainder))
        }
        return sine < 0 ? -angle : angle
    }

    /**
     * Computes the principal arccosine without subtracting nearly equal angles near +1.
     *
     * @param {number} cosine Cosine of the direction angle.
     * @returns {number} Radians in [0, π], or NaN for inputs outside [-1, 1] or NaN.
     */
    static acos(cosine) {
        const magnitude = Math.abs(cosine)
        if (magnitude < 0.5) {
            const remainder = InverseTrigonometry.#remainder(cosine, cosine * cosine)
            return Math.PI / 2 - (cosine + (remainder - PI_TAIL / 2))
        }

        const square = (1 - magnitude) / 2
        const root = Math.sqrt(square)
        const remainder = InverseTrigonometry.#remainder(root, square)
        if (cosine < 0) {
            return Math.PI - 2 * (root + (remainder - PI_TAIL / 2))
        }
        if (root === 0) {
            return 0
        }

        const head = InverseTrigonometry.#head(root)
        const tail = InverseTrigonometry.#rootTail(square, root, head)
        return 2 * (head + (tail + remainder))
    }

    /**
     * Extracts the upper word of a binary64 value. Keeping the same 21 bits
     * as the reference fixes the rounding of the small square-root correction.
     *
     * @param {number} value Nonnegative angle component or reduced root.
     * @returns {number} Value with the low 32 fraction bits cleared.
     */
    static #head(value) {
        const bits = InverseTrigonometry.#bits
        bits.setFloat64(0, value)
        bits.setUint32(4, 0)
        return bits.getFloat64(0)
    }

    /**
     * Recovers the low part of a root by factoring square - head². Squaring
     * the 21-bit head is exact in binary64 for the reduced arguments.
     *
     * @param {number} square Squared sine of a nonzero half-angle.
     * @param {number} root Binary64 square root.
     * @param {number} head Leading part of the root.
     * @returns {number} Estimate of the exact root minus its leading part.
     */
    static #rootTail(square, root, head) {
        return (square - head * head) / (root + head)
    }

    /**
     * Approximates asin(t) - t as t³ P(t²) / Q(t²). Retain the reduced square
     * before taking its square root and round the relative correction before scaling.
     *
     * @param {number} value Reduced sine in [-1/2, 1/2].
     * @param {number} square Squared sine, available before rounding the half-angle square root.
     * @returns {number} Nonlinear part of the arcsine in radians.
     */
    static #remainder(value, square) {
        const numerator = InverseTrigonometry.#evaluate(ASIN_NUMERATOR, square)
        const denominator = InverseTrigonometry.#evaluate(ASIN_DENOMINATOR, square)
        return value * ((square * numerator) / denominator)
    }

    /**
     * Evaluates a polynomial in the reduced square using Horner's rule.
     *
     * @param {ArrayLike<number>} coefficients Polynomial coefficients ordered by increasing degree.
     * @param {number} square Squared sine in [0, 1/4].
     * @returns {number} Polynomial value at the reduced square.
     */
    static #evaluate(coefficients, square) {
        let result = coefficients[coefficients.length - 1]
        for (let i = coefficients.length - 2; i >= 0; i--) {
            result = coefficients[i] + square * result
        }
        return result
    }
}
