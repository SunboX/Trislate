import { COSINE, SINE, TANGENT, TANGENT_REFLECTION } from './circular-coefficients.mjs'
import { DIAGONAL_TAIL, OCTANTS, QUARTER_TURN } from './trigonometry-data.mjs'
import { atan, atan2 } from './arctangent.mjs'
import { reduceLargeAngle } from './large-angle-reduction.mjs'

/** Angles and circular functions for the analytic curve and surface evaluators. */
export class Trigonometry {
    static #parts = new DataView(new ArrayBuffer(8))
    // Each synchronous caller consumes both residuals before writing to any caller-owned target.
    // Keep the low correction in binary64 without allocating a record for each sampled angle.
    static #residual = new Float64Array(2)
    static #pair = new Float64Array(2)

    /**
     * Evaluates the sine of a parameter, preserving the sign of zero.
     * @param {number} angle Angle in radians.
     * @returns {number} Sine, or NaN for a non-finite argument.
     */
    static sin(angle) {
        const radians = +angle
        if (Math.abs(radians) < OCTANTS[0]) {
            return Trigonometry.#sin(radians, 0, true)
        }
        const quadrant = Trigonometry.#reduce(radians)
        const leading = Trigonometry.#residual[0]
        const trailing = Trigonometry.#residual[1]
        const value = (quadrant & 1) === 0 ? Trigonometry.#sin(leading, trailing, false) : Trigonometry.#cos(leading, trailing)
        return (quadrant & 2) === 0 ? value : -value
    }

    /**
     * Evaluates the cosine of a parameter.
     * @param {number} angle Angle in radians.
     * @returns {number} Cosine, or NaN for a non-finite argument.
     */
    static cos(angle) {
        const radians = +angle
        if (Math.abs(radians) < OCTANTS[0]) {
            return Trigonometry.#cos(radians, 0)
        }
        const quadrant = Trigonometry.#reduce(radians)
        const leading = Trigonometry.#residual[0]
        const trailing = Trigonometry.#residual[1]
        const value = (quadrant & 1) === 0 ? Trigonometry.#cos(leading, trailing) : Trigonometry.#sin(leading, trailing, false)
        return ((quadrant + 1) & 2) === 0 ? value : -value
    }

    /**
     * Evaluates both coordinates of the unit circle at one parameter.
     * @param {number} angle Angle in radians.
     * @returns {[number, number]} A new array containing sine then cosine, both NaN for non-finite angles.
     */
    static sinCos(angle) {
        // Use the same typed destination as the curve and surface evaluators.
        const pair = Trigonometry.#pair
        Trigonometry.sinCosInto(angle, pair)
        return [pair[0], pair[1]]
    }

    /**
     * Writes an interleaved sine and cosine pair using a single argument reduction.
     * @param {number} angle Angle in radians. A non-finite angle writes two NaNs.
     * @param {number[]|Float64Array} target Caller-owned array with room for both results.
     * @param {number} [offset=0] Index of the sine within the supplied view. The cosine follows immediately.
     * @returns {void}
     */
    static sinCosInto(angle, target, offset = 0) {
        const radians = +angle
        if (Math.abs(radians) < OCTANTS[0]) {
            target[offset] = Trigonometry.#sin(radians, 0, true)
            target[offset + 1] = Trigonometry.#cos(radians, 0)
            return
        }
        const quadrant = Trigonometry.#reduce(radians)
        const leading = Trigonometry.#residual[0]
        const trailing = Trigonometry.#residual[1]
        const sine = Trigonometry.#sin(leading, trailing, false)
        const cosine = Trigonometry.#cos(leading, trailing)
        const first = (quadrant & 1) === 0 ? sine : cosine
        const second = (quadrant & 1) === 0 ? cosine : sine
        target[offset] = (quadrant & 2) === 0 ? first : -first
        target[offset + 1] = ((quadrant + 1) & 2) === 0 ? second : -second
    }

    /**
     * Evaluates the tangent using the negative cotangent in odd quadrants.
     * @param {number} angle Angle in radians.
     * @returns {number} Tangent, or NaN for a non-finite argument.
     */
    static tan(angle) {
        const radians = +angle
        let leading = radians
        let trailing = 0
        let reciprocal = false
        if (Math.abs(radians) >= OCTANTS[0]) {
            reciprocal = (Trigonometry.#reduce(radians) & 1) !== 0
            leading = Trigonometry.#residual[0]
            trailing = Trigonometry.#residual[1]
        }
        if (Math.abs(leading) >= TANGENT_REFLECTION) {
            // tan(π/4 - u) = (1 - tan(u))/(1 + tan(u)). The reflection keeps the series away from its poles.
            const sign = Math.sign(leading)
            const complement = Math.PI / 4 - Math.abs(leading) + (DIAGONAL_TAIL - sign * trailing)
            const correction = Trigonometry.#tangentCorrection(complement, 0)
            const t = complement + correction
            const base = reciprocal ? -1 : 1
            return sign * (base - 2 * (complement + (correction - (t * t) / (base + t))))
        }
        if (leading === 0) {
            return reciprocal ? -1 / leading : leading
        }
        const correction = Trigonometry.#tangentCorrection(leading, trailing)
        const tangent = leading + correction
        if (!reciprocal) {
            return tangent
        }

        // Refine -1/t using the residual of t*q = -1. Truncating both operands to 21 bits
        // makes their product exact and preserves the reference rounding of the corrective term.
        const estimate = -1 / tangent
        const highEstimate = Trigonometry.#highPart(estimate)
        const highTangent = Trigonometry.#highPart(tangent)
        const lowTangent = leading - highTangent + correction
        const residual = 1 + highEstimate * highTangent + highEstimate * lowTangent
        return highEstimate + estimate * residual
    }

    /**
     * Returns the principal angle of a slope.
     * @param {number} slope Ratio of vertical to horizontal components.
     * @returns {number} Angle in radians between -π/2 and π/2, or NaN for NaN input.
     */
    static atan(slope) {
        return atan(slope)
    }

    /**
     * Returns the oriented polar angle of a Cartesian direction.
     * @param {number} y Vertical component.
     * @param {number} x Horizontal component.
     * @returns {number} Angle in radians between -π and π, or NaN if either component is NaN.
     */
    static atan2(y, x) {
        return atan2(y, x)
    }

    /**
     * Writes the leading and trailing radians of the reduced angle to #residual.
     * The next reduction overwrites both slots, so callers read them immediately.
     * @param {number} x Angle outside the central octant in radians, or a non-finite value.
     * @returns {number} Quarter-turn count, modulo eight for large angles. A non-finite input
     *     returns zero and writes a NaN residual.
     */
    static #reduce(x) {
        const magnitude = Math.abs(x)
        const residual = Trigonometry.#residual
        // The negated comparison also routes NaN to the non-finite handling.
        if (!(magnitude < OCTANTS[4])) {
            return Trigonometry.#reduceWide(x, magnitude)
        }
        // The small-angle path covers one revolution plus its closing octant. Match the
        // 20 fraction bits used to classify a parameter, so nearby representations of
        // a diagonal use the same polynomial and rounding when two surfaces meet.
        let turns
        if (magnitude < OCTANTS[2]) {
            turns = magnitude < OCTANTS[1] ? 1 : 2
        } else {
            turns = magnitude < OCTANTS[3] ? 3 : 4
        }
        const quadrant = x < 0 ? -turns : turns
        const head = x - quadrant * QUARTER_TURN[0][0]
        const tail = quadrant * QUARTER_TURN[0][1]
        const leading = head - tail
        // Losing more than 16 exponent bits requires a residual smaller than
        // |x| / 2^16. Only then can the next part of π/2 be needed.
        if (Math.abs(leading) < magnitude * 2 ** -16) {
            return Trigonometry.#refine(magnitude, quadrant, head, tail)
        }
        residual[0] = leading
        residual[1] = head - leading - tail
        return quadrant
    }

    /**
     * Resolves the quarter turn beyond the first revolution and writes its residual to #residual.
     * @param {number} x Angle in radians, possibly non-finite.
     * @param {number} magnitude Absolute value of x.
     * @returns {number} Signed turn count, modulo eight for large angles, or zero for non-finite input.
     */
    static #reduceWide(x, magnitude) {
        const residual = Trigonometry.#residual
        if (!Number.isFinite(x)) {
            residual[0] = NaN
            residual[1] = 0
            return 0
        }
        if (magnitude >= Math.floor(2 ** 19 * Math.PI)) {
            const large = reduceLargeAngle(x)
            residual[0] = large.leading
            residual[1] = large.trailing
            return large.quadrant
        }

        // The quarter turn is split at successive 33-bit boundaries. Multiplying any piece by a
        // 20-bit count is exact. Each extra piece restores 33 bits lost to cancellation near an axis.
        let quadrant = Math.sign(x) * Math.round(magnitude / (Math.PI / 2))
        let head = x - quadrant * QUARTER_TURN[0][0]
        let tail = quadrant * QUARTER_TURN[0][1]
        // For larger arguments a rounded quotient can choose the neighbouring sector
        // at a half-integer. Test the residual in radians before accepting that choice.
        if (Math.abs(head - tail) > Math.PI / 4) {
            quadrant += Math.sign(head)
            head = x - quadrant * QUARTER_TURN[0][0]
            tail = quadrant * QUARTER_TURN[0][1]
        }
        return Trigonometry.#refine(magnitude, quadrant, head, tail)
    }

    /**
     * Compensates for cancellation near a quarter turn and writes the two residuals to #residual.
     * @param {number} magnitude Absolute input angle in radians.
     * @param {number} quadrant Signed number of quarter turns to subtract.
     * @param {number} head Angle after subtracting the leading multiple of π/2.
     * @param {number} tail Remaining part of that multiple to subtract.
     * @returns {number} The unchanged signed quarter-turn count.
     */
    static #refine(magnitude, quadrant, head, tail) {
        const residual = Trigonometry.#residual
        const turns = Math.abs(quadrant)
        // In the first revolution the high word identifies each axis just as it
        // identifies the diagonal bins. Only that bin uses extended cancellation.
        // For larger arguments measure exponent loss on the rounded residual.
        const first = head - tail
        if (
            Math.abs(first) < magnitude * 2 ** -16 &&
            (turns > 4 || Trigonometry.#highPart(magnitude) === Trigonometry.#highPart(turns * (Math.PI / 2))) &&
            Trigonometry.#exponent(magnitude) - Trigonometry.#exponent(first) > 16
        ) {
            const next = quadrant * QUARTER_TURN[1][0]
            const difference = head - next
            tail = quadrant * QUARTER_TURN[1][1] - (head - difference - next)
            head = difference
            if (Trigonometry.#exponent(magnitude) - Trigonometry.#exponent(head - tail) > 49) {
                const last = quadrant * QUARTER_TURN[2][0]
                const remainder = head - last
                tail = quadrant * QUARTER_TURN[2][1] - (head - remainder - last)
                head = remainder
            }
        }
        const leading = head - tail
        residual[0] = leading
        residual[1] = head - leading - tail
        return quadrant
    }

    /**
     * Evaluates the odd sine polynomial on the central interval.
     * @param {number} x High part of the residual in radians.
     * @param {number} low Low part of the residual in radians.
     * @param {boolean} direct Whether x is the original angle, with no reduction error.
     * @returns {number} Sine of the combined residual.
     */
    static #sin(x, low, direct) {
        if (x === 0) {
            return x
        }
        const z = x * x
        const cube = z * x
        const p = SINE
        const higher = p[1] + z * (p[2] + z * p[3]) + z * z * z * (p[4] + z * p[5])
        if (direct) {
            return x + cube * (p[0] + z * higher)
        }
        // Combine the low part with the small terms using sin(x + low) ≈ sin(x) + low * (1 - z/2).
        return x + (cube * p[0] + (low + z * (cube * higher - 0.5 * low)))
    }

    /**
     * Evaluates the even cosine polynomial and retains the rounding residual of the quadratic term.
     * @param {number} x High part of the residual in radians.
     * @param {number} low Low part of the residual in radians.
     * @returns {number} Cosine of the combined residual.
     */
    static #cos(x, low) {
        const z = x * x
        const p = COSINE
        const quadratic = 1 - 0.5 * z
        const residual = 1 - quadratic - 0.5 * z
        // Squaring the fourth power preserves its rounding in the eighth-order term.
        const fourth = z * z
        const higher = z * (p[0] + z * (p[1] + z * p[2])) + fourth * fourth * (p[3] + z * (p[4] + z * p[5]))
        return quadratic + (residual + (z * higher - x * low))
    }

    /**
     * Evaluates tan(x + low) - x, grouping alternating powers to shorten the multiplication chains.
     * @param {number} x High part of the residual in radians, within the polynomial interval.
     * @param {number} low Low part of the residual in radians.
     * @returns {number} Correction to the linear term for a tangent or reciprocal calculation.
     */
    static #tangentCorrection(x, low) {
        const p = TANGENT
        const z = x * x
        const square = z * z
        const even = p[2] + square * (p[4] + square * (p[6] + square * (p[8] + square * (p[10] + square * p[12]))))
        const odd = p[1] + square * (p[3] + square * (p[5] + square * (p[7] + square * (p[9] + square * p[11]))))
        const cube = x * z
        return cube * p[0] + (low + z * (cube * (odd + z * even) + low))
    }

    /**
     * Extracts the biased binary exponent used to measure cancellation in argument reduction.
     * @param {number} value Finite angle or its residual in radians.
     * @returns {number} Binary64 exponent field, zero for either zero or a subnormal.
     */
    static #exponent(value) {
        const bits = Trigonometry.#parts
        bits.setFloat64(0, value)
        return (bits.getUint32(0) >>> 20) & 2047
    }

    /**
     * Truncates a normal binary64 operand to a 21-bit significand for compensated multiplication.
     * @param {number} value Tangent or reciprocal at a reduced angle.
     * @returns {number} High part of the operand.
     */
    static #highPart(value) {
        // The high word holds the sign, exponent and 20 explicit fraction bits.
        const bits = Trigonometry.#parts
        bits.setFloat64(0, value)
        bits.setUint32(4, 0)
        return bits.getFloat64(0)
    }
}
