import { STEP, REST, COEFFICIENTS, OCTAVE, LOG_TWO, LOG_TWO_TAIL, COTH, SHIFT } from './exponential-data.mjs'
import { PI_TAIL, SHALLOW, SHALLOW_TAIL, STEEP, STEEP_TAIL } from './arctangent-data.mjs'
import { ATAN, COSINE, SINE, TANGENT, TANGENT_REFLECTION, ASIN_DENOMINATOR, ASIN_NUMERATOR } from './circular-coefficients.mjs'
import { DIAGONAL_TAIL, OCTANTS, QUARTER_TURN } from './trigonometry-data.mjs'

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

/**
 * Reduces a large radian argument with fixed-point arithmetic. Keeping the quadrant and a pair
 * of doubles avoids losing the small distance to an axis before evaluating analytic surfaces.
 */
class LargeAngle {
    static #view = new DataView(new ArrayBuffer(8))
    static #bits = 0
    static #inverse = 0n
    static #quarterTurn = new Uint32Array(5)
    static #mask = (1n << 24n) - 1n

    /**
     * Evaluates the alternating series for atan(1/d) in fixed point.
     * @param {bigint} d Positive integer denominator greater than one.
     * @param {bigint} unit Value representing one radian at the working precision.
     * @returns {bigint} Scaled arctangent, with a rounding error of at most one unit per term.
     */
    static #atanReciprocal(d, unit) {
        let sum = 0n
        let power = unit / d
        const ratio = -d * d
        for (let odd = 1n; power !== 0n; odd += 2n) {
            sum += power / odd
            power /= ratio
        }
        return sum
    }

    /**
     * Derives both conversion factors from Machin's identity on first use. A 24-bit radix keeps
     * sums of up to five products exact in a binary64 significand (48 product bits plus three).
     * @param {number} requiredBits Minimum fractional precision for 2/π.
     * @returns {void} Stores the binary reciprocal and the five most significant digits of π/2.
     */
    static #prepare(requiredBits) {
        if (requiredBits <= this.#bits) {
            return
        }
        // Cover the full binary64 exponent range plus eight digits for the remainder and cancellation.
        // Two additional guard digits absorb integer divisions in the series and the reciprocal.
        this.#bits = Math.max(requiredBits, 1024 + 8 * 24)
        const precision = BigInt(this.#bits)
        const unit = 1n << (precision + 48n)
        const radians = 8n * this.#atanReciprocal(5n, unit) - 2n * this.#atanReciprocal(239n, unit)
        this.#inverse = (unit << precision) / radians
        for (let i = 0; i < this.#quarterTurn.length; i++) {
            // π/2 has one integer bit, so its first digit contributes 23 fractional bits.
            const shift = precision + 48n - BigInt(23 + 24 * i)
            this.#quarterTurn[i] = Number((radians >> shift) & this.#mask)
        }
    }

    /**
     * Computes the quarter-turn count, keeping the same fractional cutoff in all partial products.
     * @param {bigint} mantissa Unsigned binary64 significand left-aligned to three 24-bit digits.
     * @param {number} bits Fractional bits of the reciprocal used by the leading digit.
     * @returns {bigint} Unrounded fixed-point count before applying the input exponent.
     */
    static #turns(mantissa, bits) {
        this.#prepare(bits)
        let product = 0n
        for (let offset = 0; offset < 72; offset += 24) {
            const digit = (mantissa >> BigInt(48 - offset)) & this.#mask
            // Each lower input digit needs one fewer reciprocal digit at this cutoff.
            product += digit * (this.#inverse >> BigInt(this.#bits - bits + offset))
        }
        return product
    }

    /**
     * Converts a fractional quarter-turn to radians. Each column holds products of equal weight.
     * The two summation orders preserve binary64 rounding in the leading value and its correction.
     * @param {bigint} fraction Signed numerator of the distance from the nearest quarter-turn.
     * @param {number} bits Number of binary places following the point in the numerator.
     * @returns {{leading: number, trailing: number}} Remainder and signed correction in radians.
     */
    static #radians(fraction, bits) {
        const columns = []
        let magnitude = fraction < 0n ? -fraction : fraction
        for (let i = 0; magnitude !== 0n; i++) {
            const digit = Number(magnitude & this.#mask)
            magnitude >>= 24n
            columns.push(0)
            for (let j = 0; j <= i && j < this.#quarterTurn.length; j++) {
                columns[i - j] += digit * this.#quarterTurn[j]
            }
        }

        let leading = 0
        for (let i = 0; i < columns.length; i++) {
            columns[i] *= 2 ** (24 * i - bits - 23)
            leading += columns[i]
        }
        let trailing = -leading
        for (let i = columns.length - 1; i >= 0; i--) {
            trailing += columns[i]
        }
        return fraction < 0n ? { leading: -leading, trailing: -trailing } : { leading, trailing }
    }

    /**
     * Separates a large finite argument into the nearest quarter-turn and its signed remainder.
     * @param {number} angle Radians in the large-argument range of the trigonometric kernels.
     * @returns {{quadrant: number, leading: number, trailing: number}} Signed quotient modulo eight and two-part remainder.
     */
    static reduce(angle) {
        this.#view.setFloat64(0, Math.abs(angle))
        const raw = this.#view.getBigUint64(0)
        const exponent = Number(raw >> 52n) - 1023 - 23
        const hiddenBit = 1n << 52n
        // Left-align the 53-bit significand in 72 bits, including the implicit leading one.
        const mantissa = ((raw & (hiddenBit - 1n)) | hiddenBit) << 19n

        // Align the first reciprocal digit with the three quotient bits needed for reduction modulo eight.
        // Retain four more digits below it for the reference binary64 reduction. If cancellation
        // empties the first digit, extend the product until four full digits follow a nonzero one.
        const skipped = Math.max(0, Math.floor((exponent - 3) / 24))
        for (let bits = (skipped + 5) * 24; ; bits += 24) {
            const scaled = this.#turns(mantissa, bits)
            const places = bits - exponent
            const scale = 1n << BigInt(places)
            const nearest = (scaled + scale / 2n) / scale
            const remainder = scaled - nearest * scale
            const magnitude = remainder < 0n ? -remainder : remainder
            if (magnitude >= 1n << 96n) {
                const quotient = angle < 0 ? -nearest : nearest
                const { leading, trailing } = this.#radians(angle < 0 ? -remainder : remainder, places)
                return { quadrant: Number(quotient % 8n), leading, trailing }
            }
        }
    }
}

/**
 * Reduces a large angle for sine, cosine and tangent evaluation.
 * @param {number} angle Finite angle in radians in the large-argument range (approximately 2^20 × π/2 and above).
 * @returns {{quadrant: number, leading: number, trailing: number}} Signed quarter-turn count modulo eight and remainder in radians.
 */
export function reduceLargeAngle(angle) {
    return LargeAngle.reduce(angle)
}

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
