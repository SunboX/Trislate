// Fixed-point arithmetic for generating numerical tables offline. The extra digits
// protect cancellations near roots of high-degree polynomials before binary64 rounding.
export const SCALE = 10n ** 90n

/**
 * Multiplies two fixed-point values, discarding digits beyond the working precision.
 * @param {bigint} x Scaled multiplicand.
 * @param {bigint} y Scaled multiplier.
 * @returns {bigint} Scaled product.
 */
export function multiply(x, y) {
    return (x * y) / SCALE
}

/**
 * Divides two fixed-point values at the working precision.
 * @param {bigint} x Scaled numerator.
 * @param {bigint} y Nonzero scaled denominator.
 * @returns {bigint} Scaled quotient.
 */
export function divide(x, y) {
    return (x * SCALE) / y
}

/**
 * Converts a fixed-point value to binary64 in a single rounding step.
 * @param {bigint} x Scaled real value.
 * @returns {number} Nearest representable number.
 */
export function toNumber(x) {
    return Number(`${x}e-90`)
}

/**
 * Computes a positive square root by integer Newton iteration on x times the scale.
 * @param {bigint} x Scaled nonnegative value.
 * @returns {bigint} Scaled square root rounded down.
 */
export function squareRoot(x) {
    if (x < 0n) {
        throw new RangeError('Expected a nonnegative argument')
    }
    const value = x * SCALE
    let upper = 1n << BigInt(Math.ceil(value.toString(2).length / 2))
    while (upper > 0n) {
        const next = (upper + value / upper) / 2n
        if (next >= upper) {
            break
        }
        upper = next
    }
    return upper
}

/**
 * Computes a factorial without floating-point rounding.
 * @param {number} n Nonnegative integer.
 * @returns {bigint} Integer factorial without scaling.
 */
export function factorial(n) {
    let product = 1n
    for (let factor = 2; factor <= n; factor += 1) {
        product *= BigInt(factor)
    }
    return product
}

/**
 * Computes a binomial coefficient for a polynomial basis.
 * @param {number} n Nonnegative integer degree.
 * @param {number} k Integer from zero to n, inclusive.
 * @returns {bigint} Integer coefficient without scaling.
 */
export function binomial(n, k) {
    return factorial(n) / (factorial(k) * factorial(n - k))
}

/**
 * Evaluates a Legendre polynomial and its derivative via the three-term recurrence.
 * @param {number} n Positive polynomial degree.
 * @param {bigint} x Scaled position strictly inside (-1, 1).
 * @returns {{value: bigint, slope: bigint}} Scaled polynomial and derivative.
 */
function legendre(n, x) {
    let previous = SCALE
    let value = x
    for (let degree = 2; degree <= n; degree += 1) {
        const next = (BigInt(2 * degree - 1) * multiply(x, value) - BigInt(degree - 1) * previous) / BigInt(degree)
        previous = value
        value = next
    }
    const slope = divide(BigInt(n) * (previous - multiply(x, value)), SCALE - multiply(x, x))
    return { value, slope }
}

/**
 * Constructs the Gauss-Legendre rule on [-1, 1] using symmetry and Newton refinement.
 * @param {number} order Positive number of quadrature nodes.
 * @returns {{point: bigint, weight: bigint}[]} Scaled nodes and weights in ascending node order.
 */
export function gaussRule(order) {
    const rule = new Array(order)
    for (let index = 0; index < Math.ceil(order / 2); index += 1) {
        const mirror = order - index - 1
        const guess = Math.cos((Math.PI * (index + 0.75)) / (order + 0.5))
        let point = index === mirror ? 0n : BigInt(Math.round(guess * 1e15)) * (SCALE / 10n ** 15n)
        // Each Newton step roughly doubles the correct digit count close to a root.
        for (let iteration = 0; iteration < 16; iteration += 1) {
            const { value, slope } = legendre(order, point)
            const step = divide(value, slope)
            if (step === 0n) {
                break
            }
            point -= step
        }
        const { value, slope } = legendre(order, point)
        if (value > 10000n || value < -10000n) {
            throw new Error(`Legendre root ${index} did not converge for order ${order}`)
        }
        const weight = divide(2n * SCALE, multiply(SCALE - multiply(point, point), multiply(slope, slope)))
        rule[index] = { point: -point, weight }
        rule[mirror] = { point, weight }
    }
    return rule
}

/**
 * Computes ln(2) as twice the series for atanh(1/3).
 * @returns {bigint} Natural logarithm in the generator's fixed-point units.
 */
export function logTwo() {
    let sum = 0n
    let power = SCALE / 3n
    for (let odd = 1n; power > 0n; odd += 2n) {
        sum += power / odd
        power /= 9n
    }
    return 2n * sum
}

/**
 * Integrates the geometric series for 1/(1+t²) up to t = 1/n.
 * The result gives the rotations used in the tangent addition rule.
 * @param {bigint} n Unscaled integer denominator, at least two.
 * @returns {bigint} Angle in radians in fixed-point units.
 */
export function inverseAngle(n) {
    let sum = 0n
    let power = SCALE / n
    for (let odd = 1n; power !== 0n; odd += 2n) {
        sum += power / odd
        power /= -(n * n)
    }
    return sum
}
