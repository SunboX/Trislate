import { SCALE, binomial, divide, factorial, gaussRule, multiply, squareRoot, toNumber } from './precision.mjs'

const GAUSS_ORDER = 30
const PROJECTION_MODES = 20
const MAXIMUM_MODES = 55
const PARITY_COLUMNS = 31
const HERMITE_TERMS = 4

/**
 * Builds projection, change-of-basis and truncation tables on [-1, 1]. The first four powers
 * represent a cubic Hermite interpolant. Every later mode has a double zero at each endpoint,
 * so varying its coefficient leaves both endpoint positions and tangents unchanged.
 *
 * @returns {{POSITIVE_GAUSS_NODES: number[], JACOBI_PROJECTION_WEIGHTS: number[], C1_POWER_BASIS: number[], JACOBI_UNIFORM_NORMS: number[]}}
 * Positive nodes, weighted modes, packed monomial coefficients and uniform norms, rounded to binary64.
 */
export function jacobiTables() {
    const positiveNodes = gaussRule(GAUSS_ORDER).filter(({ point }) => point > 0n)
    const weights = []
    const maxima = []
    const basis = []
    for (let degree = 0; degree < HERMITE_TERMS; degree += 1) {
        basis.push([...Array(degree).fill(0n), SCALE])
    }

    let roots = []
    for (let order = 0; order < 2 * PARITY_COLUMNS - HERMITE_TERMS; order += 1) {
        const polynomial = jacobiPolynomial(order)
        const mode = constrainedMode(polynomial)
        basis.push(mode)

        // The degree-14 fit uses nine additional degrees to estimate the truncation error.
        // On the negative half, even modes use the same weight and odd modes use its negative.
        if (order < PROJECTION_MODES) {
            for (const { point, weight } of positiveNodes) {
                weights.push(toNumber(multiply(weight, evaluate(mode, point))))
            }
        }
        if (order < MAXIMUM_MODES) {
            // Successive Jacobi polynomials with fixed parameters have strictly interlacing zeros.
            if (order > 0) {
                roots = interlacedRoots(polynomial, roots)
            }
            maxima.push(toNumber(uniformNorm(polynomial, mode, roots)))
        }
    }

    return {
        POSITIVE_GAUSS_NODES: positiveNodes.map(({ point }) => toNumber(point)),
        JACOBI_PROJECTION_WEIGHTS: weights,
        C1_POWER_BASIS: packPowerBasis(basis),
        JACOBI_UNIFORM_NORMS: maxima
    }
}

/**
 * Expands the Jacobi polynomial P_n^(4,4) in ascending powers. The leading coefficient is
 * 2^(-n) binomial(2n+8, n). Matching powers in (1-x²)P″ - 10xP′ + n(n+9)P = 0 determines
 * each lower coefficient of the same parity. The opposite parity vanishes by symmetry.
 *
 * @param {number} order Nonnegative polynomial degree n.
 * @returns {bigint[]} Scaled coefficients from the constant through the leading term.
 */
function jacobiPolynomial(order) {
    const polynomial = Array(order + 1).fill(0n)
    polynomial[order] = (binomial(2 * order + 8, order) * SCALE) / 2n ** BigInt(order)
    for (let power = order; power >= 2; power -= 2) {
        const numerator = BigInt(power * (power - 1))
        const denominator = BigInt((order - power + 2) * (order + power + 7))
        polynomial[power - 2] = (-numerator * polynomial[power]) / denominator
    }
    return polynomial
}

/**
 * Forms B_n = (1-x²)² P_n^(4,4) / sqrt(h_n). Squaring the endpoint factor gives the Jacobi
 * weight (1-x²)^4, whose squared polynomial norm h_n makes these modes orthonormal in dx.
 *
 * @param {bigint[]} polynomial Scaled coefficients of P_n^(4,4) in ascending powers.
 * @returns {bigint[]} Scaled monomial coefficients of the normalized degree n+4 mode.
 */
function constrainedMode(polynomial) {
    const order = polynomial.length - 1
    const numerator = 512n * factorial(order + 4) ** 2n
    const denominator = BigInt(2 * order + 9) * factorial(order) * factorial(order + 8)
    const norm = squareRoot((numerator * SCALE) / denominator)
    const mode = Array(polynomial.length + HERMITE_TERMS).fill(0n)
    for (let power = 0; power < polynomial.length; power += 1) {
        const coefficient = divide(polynomial[power], norm)
        mode[power] += coefficient
        mode[power + 2] -= 2n * coefficient
        mode[power + 4] += coefficient
    }
    return mode
}

/**
 * Evaluates a polynomial of definite parity by Horner's rule in x².
 *
 * @param {bigint[]} polynomial Scaled coefficients in ascending order, with nonzero leading term.
 * @param {bigint} point Scaled coordinate in [-1, 1].
 * @returns {bigint} Scaled polynomial value.
 */
function evaluate(polynomial, point) {
    const degree = polynomial.length - 1
    const squared = multiply(point, point)
    let value = polynomial[degree]
    for (let power = degree - 2; power >= 0; power -= 2) {
        value = multiply(value, squared) + polynomial[power]
    }
    return degree % 2 === 0 ? value : multiply(value, point)
}

/**
 * Finds the maximum absolute value of a mode. Differentiating leaves a factor of (1-x²)
 * times Q = (1-x²)P′ - 4xP, up to normalization. The mode vanishes at the n interior
 * roots and both endpoints. Rolle's theorem gives a stationary point in every gap,
 * accounting for all n+1 roots of Q. Symmetry pairs opposite extrema in magnitude.
 *
 * @param {bigint[]} polynomial Scaled coefficients of P_n^(4,4).
 * @param {bigint[]} mode Scaled coefficients of the corresponding normalized mode.
 * @param {bigint[]} roots All interior zeros of P_n^(4,4) in ascending order.
 * @returns {bigint} Scaled uniform norm of the mode.
 */
function uniformNorm(polynomial, mode, roots) {
    const stationary = Array(polynomial.length + 1).fill(0n)
    for (let power = 0; power < polynomial.length; power += 1) {
        if (power > 0) {
            stationary[power - 1] += BigInt(power) * polynomial[power]
        }
        stationary[power + 1] -= BigInt(power + 4) * polynomial[power]
    }
    let maximum = 0n
    for (const point of interlacedRoots(stationary, roots)) {
        if (point < 0n) {
            continue
        }
        const value = evaluate(mode, point)
        const magnitude = value < 0n ? -value : value
        if (magnitude > maximum) {
            maximum = magnitude
        }
    }
    return maximum
}

/**
 * Isolates every real root of a degree-d polynomial of definite parity given d-1 separators.
 * Reflection supplies the negative roots. For odd degree the central root is exactly zero.
 *
 * @param {bigint[]} polynomial Scaled coefficients in ascending powers.
 * @param {bigint[]} separators Sorted scaled points in (-1, 1), one between each consecutive pair of roots.
 * @returns {bigint[]} Scaled roots in ascending order.
 * @throws {RangeError} If the number of brackets or the signs at their boundaries are inconsistent.
 */
function interlacedRoots(polynomial, separators) {
    const degree = polynomial.length - 1
    if (separators.length !== degree - 1) {
        throw new RangeError('Each polynomial root needs one interval')
    }
    const bounds = [-SCALE, ...separators, SCALE]
    const roots = Array(degree).fill(0n)
    for (let index = Math.ceil(degree / 2); index < degree; index += 1) {
        const root = bisectRoot(polynomial, bounds[index], bounds[index + 1])
        roots[index] = root
        roots[degree - 1 - index] = -root
    }
    return roots
}

/**
 * Bisects an interval known to contain a single simple root. A width below 2^-96 keeps
 * the location error well below binary64 precision when evaluating the extremum.
 *
 * @param {bigint[]} polynomial Scaled coefficients of an even or odd polynomial.
 * @param {bigint} lower Scaled left boundary.
 * @param {bigint} upper Scaled right boundary.
 * @returns {bigint} Scaled approximation of the root.
 * @throws {RangeError} If the endpoints do not bracket a sign change.
 */
function bisectRoot(polynomial, lower, upper) {
    const left = evaluate(polynomial, lower)
    const right = evaluate(polynomial, upper)
    const leftIsNegative = left < 0n
    if (left === 0n || right === 0n || leftIsNegative === (right < 0n)) {
        throw new RangeError('Expected opposite signs at the ends of the root interval')
    }
    const tolerance = SCALE >> 96n
    while (upper - lower > tolerance) {
        const middle = (lower + upper) / 2n
        const value = evaluate(polynomial, middle)
        if (value === 0n) {
            return middle
        }
        if (leftIsNegative === (value < 0n)) {
            lower = middle
        } else {
            upper = middle
        }
    }
    return (lower + upper) / 2n
}

/**
 * Packs the upper triangles for the even powers followed by the odd powers. Each row
 * corresponds to a monomial and lists all modes that can contain that power.
 *
 * @param {bigint[][]} basis Scaled coefficient vectors indexed by degree, then power.
 * @returns {number[]} Row-major coefficients rounded to binary64.
 */
function packPowerBasis(basis) {
    const packed = []
    for (let parity = 0; parity < 2; parity += 1) {
        for (let power = parity; power < basis.length; power += 2) {
            for (let degree = power; degree < basis.length; degree += 2) {
                packed.push(toNumber(basis[degree][power]))
            }
        }
    }
    return packed
}
