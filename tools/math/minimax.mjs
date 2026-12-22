import { SCALE, divide, multiply } from './precision.mjs'

/**
 * Solves for a degree n-2 polynomial with weighted errors +e,-e,+e,... at n points.
 * The sign of e is free. The first n-1 solution entries are the coefficients.
 * @param {(x: bigint) => bigint} target Function sampled in fixed-point units.
 * @param {(x: bigint) => bigint} weight Positive weight at the chosen points, also in fixed-point units.
 * @param {bigint[]} nodes Ordered fixed-point abscissae of the candidate error extrema.
 * @returns {bigint[]} Fixed-point coefficients in ascending order.
 * @throws {RangeError} If fixed-point precision cannot resolve the linear system.
 */
function interpolate(target, weight, nodes) {
    const size = nodes.length
    const rows = nodes.map((x, i) => {
        const w = weight(x)
        const row = [w]
        for (let power = 1; power < size - 1; power++) {
            row.push(multiply(x, row[power - 1]))
        }
        row.push(i % 2 === 0 ? SCALE : -SCALE, multiply(w, target(x)))
        return row
    })
    for (let column = 0; column < size; column++) {
        const pivot = rows[column][column]
        if (pivot === 0n) {
            throw new RangeError('Insufficient precision for polynomial interpolation')
        }
        const normalized = rows[column].map((entry) => divide(entry, pivot))
        rows[column] = normalized
        for (let i = 0; i < size; i++) {
            if (i !== column) {
                const multiplier = rows[i][column]
                rows[i] = rows[i].map((entry, j) => entry - multiply(multiplier, normalized[j]))
            }
        }
    }
    return rows.slice(0, -1).map((row) => row[size])
}

/**
 * Searches for a nearby extremum of the weighted error. Central differences use only
 * the supplied function, so the generator does not need symbolic derivatives.
 * @param {(x: bigint) => bigint} error Signed weighted error evaluated at a fixed-point position.
 * @param {bigint} start Current estimated extremum in fixed-point units.
 * @param {bigint} lower Lower bound on this search, between the current and preceding extrema.
 * @param {bigint} upper Upper bound on this search, between the current and following extrema.
 * @returns {bigint} Refined position in the same units as start.
 */
function refine(error, start, lower, upper) {
    // At 90 working digits, a relative step of 1e-13 leaves around 64 digits
    // for the second derivative while limiting the slope error to O(1e-26).
    const h = (upper - lower) / 10n ** 13n
    const sign = error(start) >= 0n ? 1n : -1n
    let x = start
    for (let iteration = 0; iteration < 8; iteration++) {
        const left = error(x - h)
        const center = error(x)
        const right = error(x + h)
        const slope = right - left
        const curvature = (left + right) - 2n * center
        if (slope * sign > 0n) {
            lower = x
        } else {
            upper = x
        }
        // Keep a Newton step only if it heads to the extremum of the correct sign.
        if (curvature * sign < 0n) {
            const step = (h * slope) / (2n * curvature)
            if (step <= h && step >= -h) {
                return x - step
            }
            if (x - step > lower + h && x - step < upper - h) {
                x -= step
                continue
            }
        }
        x = (lower + upper) / 2n
    }
    return x
}

/**
 * Generates a polynomial by Remez exchange for smooth functions with alternating
 * error extrema and a nonzero error at the right endpoint. A zero left weight
 * moves the first extremum into the interval. All functions use SCALE units.
 * @param {(x: bigint) => bigint} target Real function to approximate on the given interval.
 * @param {number} degree Desired polynomial degree, a positive integer.
 * @param {bigint} lower Left endpoint in fixed-point units.
 * @param {bigint} upper Right endpoint, greater than lower, in fixed-point units.
 * @param {(x: bigint) => bigint} [weight] Positive multiplier on the error, optionally zero at lower. Defaults to one.
 * @param {number} [leftOrder] Order of a left endpoint zero in weight, defaulting to one if present and zero otherwise.
 * @returns {bigint[]} Coefficients in ascending powers of x, in fixed-point units.
 * @throws {RangeError} If fixed-point precision cannot resolve the interpolation system or the extrema fail to converge.
 */
export function minimax(target, degree, lower, upper, weight = () => SCALE, leftOrder = weight(lower) === 0n ? 1 : 0) {
    const last = degree + 1
    // Start near the extrema of T_(degree+1). For a weight that vanishes
    // at the left endpoint move the first guess into the interval by roughly
    // two thirds of a node spacing per zero. The Newton iterations refine it.
    const shift = (2 * leftOrder) / 3
    const nodes = []
    for (let i = 0; i <= last; i++) {
        const angle = (Math.PI * (i + shift)) / (last + shift)
        const fraction = BigInt(Math.round((1 - Math.cos(angle)) * 2 ** 52))
        nodes.push(lower + (((upper - lower) * fraction) >> 53n))
    }
    for (let pass = 0; pass < 16; pass++) {
        const coefficients = interpolate(target, weight, nodes)

        /**
         * Calculates the signed weighted error at x for this Remez iteration.
         * @param {bigint} x Abscissa in fixed-point units.
         * @returns {bigint} Scaled error of the current polynomial.
         */
        function error(x) {
            let value = 0n
            for (let i = degree; i >= 0; i--) {
                value = multiply(value, x) + coefficients[i]
            }
            return multiply(weight(x), value - target(x))
        }

        const previous = nodes.slice()
        let converged = true
        for (let i = leftOrder === 0 ? 1 : 0; i < last; i++) {
            const left = i === 0 ? lower : (previous[i - 1] + previous[i]) / 2n
            const right = (previous[i] + previous[i + 1]) / 2n
            nodes[i] = refine(error, previous[i], left, right)
            const movement = nodes[i] - previous[i]
            if ((movement < 0n ? -movement : movement) > (upper - lower) / 10n ** 18n) {
                converged = false
            }
        }
        if (converged) {
            return coefficients
        }
    }
    throw new RangeError('Minimax extrema did not converge')
}
