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
