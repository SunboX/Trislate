import { SCALE, binomial, divide, gaussRule, multiply, toNumber } from './precision.mjs'

/**
 * Integrates products of Bernstein basis functions on [0,1] via the beta integral.
 * @param {number} degree Common degree of the two Bernstein polynomials.
 * @returns {bigint[][]} Scaled symmetric mass matrix, indexed by control point.
 */
function massMatrix(degree) {
    const rows = []
    for (let i = 0; i <= degree; i += 1) {
        const row = []
        for (let j = 0; j <= degree; j += 1) {
            const numerator = binomial(degree, i) * binomial(degree, j)
            const denominator = BigInt(2 * degree + 1) * binomial(2 * degree, i + j)
            row.push(divide(numerator, denominator))
        }
        rows.push(row)
    }
    return rows
}

/**
 * Inverts the normal matrix for a fit with endpoint values and first derivatives fixed.
 * Columns 0, 1, n-1 and n are constrained. The remaining columns are independent,
 * so their Gram matrix is positive definite and every elimination pivot is positive.
 * @param {bigint[][]} mass Scaled Bernstein mass matrix.
 * @returns {number[][]} Inverse Gram matrix for the unconstrained control points.
 */
function inverseForFreePoles(mass) {
    const size = mass.length - 4
    const rows = []
    for (let i = 0; i < size; i += 1) {
        const row = new Array(2 * size).fill(0n)
        for (let j = 0; j < size; j += 1) {
            for (const coefficients of mass) {
                row[j] += multiply(coefficients[i + 2], coefficients[j + 2])
            }
        }
        row[size + i] = SCALE
        rows.push(row)
    }

    for (let column = 0; column < size; column += 1) {
        const pivot = rows[column][column]
        if (pivot <= 0n) {
            throw new RangeError('Bernstein normal matrix lost positive definiteness')
        }
        const unit = rows[column].map((value) => divide(value, pivot))
        rows[column] = unit
        for (let i = 0; i < size; i += 1) {
            if (i !== column) {
                const factor = rows[i][column]
                rows[i] = rows[i].map((value, j) => value - multiply(factor, unit[j]))
            }
        }
    }
    return rows.map((row) => row.slice(size).map(toNumber))
}

/**
 * Evaluates powers on the interpolation grid with consistent binary64 rounding.
 * Powers through two need at most one multiplication. For higher powers, split
 * the exact result around the nearest power of two on a logarithmic scale.
 * Round the residual before adding it back, as in a range-reduced exponential.
 * This keeps the last significant digit of the sampled basis stable across runtimes.
 * @param {number} coordinate Mapped interior quadrature coordinate or its complement.
 * @param {number} exponent Nonnegative integer no greater than the fitting degree.
 * @returns {number} Binary64 power used in the sampled Bernstein basis.
 */
function gridPower(coordinate, exponent) {
    if (exponent === 0) {
        return 1
    }
    if (exponent === 1) {
        return coordinate
    }
    if (exponent === 2) {
        return coordinate * coordinate
    }

    // All grid coordinates fit in 64 fractional bits. Even at degree ten the
    // unscaled numerator stays within the exponent range of a binary64 number.
    const numerator = BigInt(coordinate * 2 ** 64) ** BigInt(exponent)
    const lower = 1n << BigInt(numerator.toString(2).length - 1)
    // The geometric midpoint between adjacent powers of two is sqrt(2) times the lower one.
    const base = numerator * numerator > 2n * lower * lower ? 2n * lower : lower
    const residual = Number(numerator - base)
    return (Number(base) + residual) * 2 ** (-64 * exponent)
}

/**
 * Evaluates each basis function on the quadrature grid mapped from [-1,1] to [0,1].
 * The interpolation grid and sampled values use 15 significant decimal digits.
 * The quadrature weights and the coordinates used to sample geometry retain full precision.
 * @param {number} degree Bernstein degree.
 * @param {number[]} points Legendre nodes in ascending order.
 * @returns {number[][]} One row per basis function, one column per sample.
 */
function sampledBasis(degree, points) {
    const grid = points.map((point) => (1 + Number(point.toPrecision(15))) / 2)
    const basis = []
    for (let i = 0; i <= degree; i += 1) {
        const scale = Number(binomial(degree, i))
        basis.push(grid.map((t) => Number((scale * gridPower(1 - t, degree - i) * gridPower(t, i)).toPrecision(15))))
    }
    return basis
}

/**
 * Generates the integration and least-squares operators for the supported fitting degrees.
 * The geometry sampler visits positive nodes from the right, then zero, then negative
 * nodes from the left. The fit itself sums the samples in increasing parameter order.
 * @returns {Record<number, {mass: number[][], inverse: number[][], bernstein: number[][], points: number[], weights: number[]}>}
 * Tables keyed by polynomial degree.
 */
export function bernsteinTables() {
    const tables = {}
    for (let degree = 5; degree <= 10; degree += 1) {
        const mass = massMatrix(degree)
        const rule = gaussRule(2 * degree + 1)
        const visits = [...rule.slice(degree).reverse(), ...rule.slice(0, degree)]
        tables[degree] = {
            mass: mass.map((row) => row.map(toNumber)),
            inverse: inverseForFreePoles(mass),
            bernstein: sampledBasis(
                degree,
                rule.map(({ point }) => toNumber(point))
            ),
            points: visits.map(({ point }) => toNumber(point)),
            weights: visits.map(({ weight }) => toNumber(weight))
        }
    }
    return tables
}
