import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SCALE, divide, logTwo, multiply, toNumber } from './precision.mjs'

// A logarithm of a positive finite binary64 value has magnitude below 2^10.
// Multiples of 2^-43 can therefore be added exactly across the exponent range.
const grid = SCALE >> 43n
const naturalLogTwo = logTwo()
const implicitBit = 1n << 52n
const bits = new DataView(new ArrayBuffer(8))

/**
 * Computes a high-precision reference logarithm for binary64 inputs. Split at
 * the closer power of two to reduce cancellation around one.
 * @param {number} value Positive finite input.
 * @returns {bigint} Natural logarithm in units of 1/SCALE.
 */
export function scaledLogarithm(value) {
    const shift = value < 2 ** -1022 ? 52 : 0
    bits.setFloat64(0, value * 2 ** shift)
    const word = bits.getBigUint64(0)
    const exponent = (word >> 52n) - 1023n - BigInt(shift)
    const significand = implicitBit | (word & (implicitBit - 1n))
    if (2n * significand >= 3n * implicitBit) {
        return (exponent + 1n) * naturalLogTwo + fixedLogarithm(significand * (SCALE >> 53n))
    }
    return exponent * naturalLogTwo + fixedLogarithm(significand * (SCALE >> 52n))
}

/**
 * Integrates 2 / (1 - t²) from zero to t = (value - 1) / (value + 1).
 * Each successive odd power has at most 1/9 the magnitude of its predecessor.
 * @param {bigint} value Fixed-point input in the closed interval [1/2, 2].
 * @returns {bigint} Natural logarithm in units of 1/SCALE.
 */
export function fixedLogarithm(value) {
    let power = divide(value - SCALE, value + SCALE)
    const square = multiply(power, power)
    let sum = 0n
    for (let degree = 1n; power !== 0n; degree += 2n) {
        sum += power / degree
        power = multiply(power, square)
    }
    return 2n * sum
}

/**
 * Sums the exponential series at the central point of a local logarithm grid.
 * @param {number} index Signed coordinate in steps of 2^-43.
 * @returns {bigint} Exponential of the grid point in fixed-point units.
 */
function gridExponential(index) {
    const argument = BigInt(index) * grid
    let sum = SCALE
    let term = SCALE
    for (let degree = 1n; term !== 0n; degree += 1n) {
        term = multiply(term, argument) / degree
        sum += term
    }
    return sum
}

/**
 * Selects the reciprocal that brings -log(reciprocal) closest to the grid while
 * keeping the error of the rounded center subtraction below 2^-66 after scaling.
 * @param {number} midpoint Center of an interval in [11/16, 11/8).
 * @returns {number} Binary64 reciprocal near 1/midpoint.
 * @throws {Error} If no candidate in the search interval meets both error bounds.
 */
function selectReciprocal(midpoint) {
    // Work in integer units of the candidate's last bit. The residual between
    // an argument and the center is bounded by the half-width plus its offset,
    // so the coarsest spacing of that difference is 2^-61 or 2^-60.
    const digits = midpoint < 1 ? 52 : 53
    const subtractionBits = midpoint < 1 ? 61 : 60
    const productUnit = 1n << BigInt(digits + subtractionBits)
    const limit = productUnit >> 66n
    const unit = SCALE >> BigInt(digits)
    const target = 2 ** digits / midpoint
    const middle = Math.round(-toNumber(scaledLogarithm(midpoint)) * 2 ** 43)
    const exponential = gridExponential(middle)
    const start = toNumber(exponential) * 2 ** digits
    const fraction = toNumber((exponential << BigInt(digits)) - BigInt(start) * SCALE)
    const slope = start / 2 ** 43

    // A window of 2^29 steps keeps the relative displacement below 2^-23.
    // Each log step moves the reciprocal by 512 to 1024 units. One extra
    // step covers rounding the middle and the curvature of exp over the window.
    const radius = 2 ** 29
    const steps = Math.ceil(radius / slope) + 1
    let best = 0
    let error = SCALE >> 66n
    for (let offset = -steps; offset <= steps; offset++) {
        // Screen exp(x + h) via exp(x) * (1 + h + h²/2). At |h| near 2^-23
        // the cubic is below 2^-18 units. A relative error below 2^-66 needs
        // less than 2^-13 units, so allow twice that before the exact checks.
        const position = fraction + offset * slope * (1 + offset / 2 ** 44)
        const nearest = Math.round(position)
        if (Math.abs(position - nearest) > 2 ** -12) {
            continue
        }
        const candidate = start + nearest
        if (Math.abs(candidate - target) > radius) {
            continue
        }

        // If q = m / 2^digits, the distance of 1/q to the subtraction grid
        // times q is the distance of productUnit to a multiple of m, divided
        // by productUnit. This comparison needs no floating-point division.
        const m = BigInt(candidate)
        const remainder = productUnit % m
        if (remainder >= limit && m - remainder >= limit) {
            continue
        }
        const difference = fixedLogarithm(m * unit) - BigInt(middle + offset) * grid
        const distance = difference < 0n ? -difference : difference
        if (distance < error) {
            best = candidate / 2 ** digits
            error = distance
        }
    }
    if (best === 0) {
        throw new Error(`No logarithm center met the error bounds near ${midpoint}`)
    }
    return best
}

/**
 * Constructs the reduction table indexed by the top seven fraction bits.
 * Folding the significand at 11/8 makes the interval width 1/256 below one
 * and 1/128 above it. The center and its tail are rounded separately.
 * @returns {string} Deterministic ECMAScript source for the binary64 logarithm.
 * @throws {Error} If a cell lacks a reciprocal meeting the reduction error bounds.
 */
export function logarithmData() {
    const centers = []
    for (let index = 0; index < 128; index++) {
        const significand = 1 + (index + 0.5) / 128
        const midpoint = significand < 11 / 8 ? significand : significand / 2
        const inverse = selectReciprocal(midpoint)
        const reciprocal = BigInt(inverse * 2 ** 53) * (SCALE >> 53n)
        const center = divide(SCALE, reciprocal)
        const leading = toNumber(center)
        const tail = center - BigInt(leading * 2 ** 53) * (SCALE >> 53n)
        centers.push(`    [${inverse}, ${toNumber(-fixedLogarithm(reciprocal))}, ${leading}, ${toNumber(tail)}]`)
    }
    const head = ((naturalLogTwo + grid / 2n) / grid) * grid
    return `// Generated by tools/math/logarithm.mjs. Run npm run generate:elementary to refresh.
export const LOG_TWO = [${toNumber(head)}, ${toNumber(naturalLogTwo - head)}]

// Each row holds q, -ln(q), and the leading and trailing parts of 1/q.
export const CENTERS = [
${centers.join(',\n')}
]
`
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await writeFile(new URL('../../src/brep/surfaces/analytic/numeric/logarithm-data.mjs', import.meta.url), logarithmData())
}
