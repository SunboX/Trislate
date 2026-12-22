import { PcurveBandMatrix } from '../bspline/projected-pcurves/interpolation-band-matrix.mjs'
import {
    POSITIVE_GAUSS_NODES,
    JACOBI_PROJECTION_WEIGHTS,
    C1_POWER_BASIS,
    JACOBI_UNIFORM_NORMS
} from './c1-jacobi-coefficients.mjs'

/** Fits C1 polynomial segments and converts them to a pcurve representation. */
export class C1CurveApproximation {
    /**
     * Approximates one smooth interval using the C1 Jacobi projection and polynomial conversion.
     *
     * Single-interval approximation fixes endpoint values and derivatives, projects the residual using
     * Polynomial evaluation's Gauss weights, and reduces its degree by the Jacobi error bound. The conversion to
     * poles follows polynomial to control point conversion, including Schoenberg parameter arithmetic.
     * The returned error lets a caller decide whether the interval needs subdivision.
     *
     * @param {number} firstParameter Lower source parameter.
     * @param {number} lastParameter Upper source parameter.
     * @param {(parameter: number, derivative: number) => number[]} evaluate Evaluator for position and tangent in working coordinates.
     * @param {number} [tolerance=1e-5] Absolute vector error tolerance.
     * @param {number} [maximumDegree=14] Maximum degree, from three through fourteen.
     * @returns {{degree: number, controlPoints: number[][], knots: number[], multiplicities: number[], maximumError: number}} Single-span approximation.
     */
    static approximateC1Curve(firstParameter, lastParameter, evaluate, tolerance = 1e-5, maximumDegree = 14) {
        const polynomial = C1CurveApproximation.approximateC1Polynomial(firstParameter, lastParameter, evaluate, tolerance, maximumDegree)
        return {
            degree: polynomial.degree,
            controlPoints: C1CurveApproximation.#convertPowerPolynomialToPoles(polynomial.powerCoefficients, firstParameter, lastParameter),
            knots: [firstParameter, lastParameter],
            multiplicities: [polynomial.degree + 1, polynomial.degree + 1],
            maximumError: polynomial.maximumError
        }
    }

    /**
     * Builds single-interval approximation's C1 polynomial before B-spline conversion.
     * A tolerance array represents independent one-dimensional subspaces, as used
     * by pcurve parameter alignment; a scalar retains the single vector-subspace norm.
     * @param {number} firstParameter Lower source parameter.
     * @param {number} lastParameter Upper source parameter.
     * @param {(parameter: number, derivative: number) => number[]} evaluate position and tangent evaluation.
     * @param {number|number[]} tolerance Vector tolerance or independent component tolerances.
     * @param {number} [maximumDegree=14] Degree limit.
     * @param {number} [minimumDegree=0] Minimum retained degree after interval cutting.
     * @returns {object} Jacobi coefficients, power coefficients, degree and error bounds.
     */
    static approximateC1Polynomial(firstParameter, lastParameter, evaluate, tolerance, maximumDegree = 14, minimumDegree = 0) {
        if (!Number.isFinite(firstParameter) || !Number.isFinite(lastParameter) || !(lastParameter > firstParameter)) {
            throw new RangeError('C1 approximation requires a finite increasing parameter interval')
        }
        const tolerances = Array.isArray(tolerance) ? tolerance : [tolerance]
        if (tolerances.some((value) => !(value > 0) || !Number.isFinite(value)) ||
            !Number.isInteger(maximumDegree) || maximumDegree < 3 || maximumDegree > 14) {
            throw new RangeError('C1 approximation requires a positive tolerance and a maximum degree from three through fourteen')
        }

        // Jacobi polynomial parameter selection(C1, maximumDegree, 1) uses a 30-point rule and nine extra terms.
        const workDegree = maximumDegree + 9
        const halfSpan = (lastParameter - firstParameter) / 2
        const midpoint = (lastParameter + firstParameter) / 2
        const firstDerivative = evaluate(firstParameter, 1).map((value) => value * halfSpan)
        const firstPoint = evaluate(firstParameter, 0)
        const lastDerivative = evaluate(lastParameter, 1).map((value) => value * halfSpan)
        const lastPoint = evaluate(lastParameter, 0)
        const dimension = firstPoint.length
        if (Array.isArray(tolerance) && tolerance.length !== dimension) {
            throw new RangeError('Independent C1 tolerances must match the evaluator dimension')
        }
        const hermite = firstPoint.map((value, axis) => C1CurveApproximation.#solveC1HermiteSystem([
            value, firstDerivative[axis], lastPoint[axis], lastDerivative[axis]
        ]))

        // Preserve the adaptor call order: the solver evaluates all positive Gauss points before negatives.
        const positivePoints = POSITIVE_GAUSS_NODES.map((parameter) => evaluate(halfSpan * parameter + midpoint, 0))
        const sums = []
        const differences = []
        for (let index = 0; index < POSITIVE_GAUSS_NODES.length; index += 1) {
            const parameter = POSITIVE_GAUSS_NODES[index]
            const negativePoint = evaluate(-halfSpan * parameter + midpoint, 0)
            const positiveHermite = hermite.map((coefficients) => C1CurveApproximation.#evaluatePowerPolynomial(coefficients, parameter))
            const negativeHermite = hermite.map((coefficients) => C1CurveApproximation.#evaluatePowerPolynomial(coefficients, -parameter))
            sums.push(positivePoints[index].map((value, axis) => value + negativePoint[axis] - positiveHermite[axis] - negativeHermite[axis]))
            differences.push(
                positivePoints[index].map((value, axis) => value - negativePoint[axis] - positiveHermite[axis] + negativeHermite[axis])
            )
        }
        const jacobi = Array.from({ length: workDegree + 1 }, (unused, index) => hermite.map((coefficients) => coefficients[index] ?? 0))
        for (let parity = 0; parity < 2; parity += 1) {
            const values = parity === 0 ? sums : differences
            for (let coefficient = parity; coefficient <= workDegree - 4; coefficient += 2) {
                for (let axis = 0; axis < dimension; axis += 1) {
                    let value = 0
                    for (let index = 0; index < POSITIVE_GAUSS_NODES.length; index += 1) {
                        value += JACOBI_PROJECTION_WEIGHTS[coefficient * 15 + index] * values[index][axis]
                    }
                    jacobi[coefficient + 4][axis] = value
                }
            }
        }
        const reducedDegree = Array.isArray(tolerance)
            ? Math.max(...tolerance.map((value, axis) => C1CurveApproximation.#reduceC1JacobiDegree(jacobi.map((row) => [row[axis]]), maximumDegree, value)))
            : C1CurveApproximation.#reduceC1JacobiDegree(jacobi, maximumDegree, tolerance)
        const degree = Math.max(minimumDegree, reducedDegree)
        const powerCoefficients = C1CurveApproximation.#convertC1JacobiToPower(jacobi, degree)
        const maximumErrors = Array.isArray(tolerance)
            ? tolerance.map((unused, axis) => C1CurveApproximation.#resolveC1JacobiMaximumError(jacobi.map((row) => [row[axis]]), reducedDegree))
            : [C1CurveApproximation.#resolveC1JacobiMaximumError(jacobi, reducedDegree)]
        return {
            degree,
            jacobiCoefficients: jacobi,
            powerCoefficients,
            maximumErrors,
            maximumError: Math.max(...maximumErrors)
        }
    }

    /**
     * Solves Hermite interpolation's endpoint system with scaled-pivot LU arithmetic.
     * @param {number[]} values Endpoint value, derivative, value, derivative.
     * @returns {number[]} Ascending cubic coefficients on [-1, 1].
     * @private
     */
    static #solveC1HermiteSystem(values) {
        const matrix = [[1, -1, 1, -1], [0, 1, -2, 3], [1, 1, 1, 1], [0, 1, 2, 3]]
        const scales = matrix.map((row) => 1 / Math.max(...row.map(Math.abs)))
        const pivots = []
        for (let column = 0; column < 4; column += 1) {
            for (let row = 0; row < column; row += 1) {
                let value = matrix[row][column]
                for (let index = 0; index < row; index += 1) {
                    value -= matrix[row][index] * matrix[index][column]
                }
                matrix[row][column] = value
            }
            let largest = 0
            let pivot = 0
            for (let row = column; row < 4; row += 1) {
                let value = matrix[row][column]
                for (let index = 0; index < column; index += 1) {
                    value -= matrix[row][index] * matrix[index][column]
                }
                matrix[row][column] = value
                const scaled = scales[row] * Math.abs(value)
                // LU decomposition intentionally selects the last equal pivot.
                if (scaled < largest) {
                    continue
                }
                largest = scaled
                pivot = row
            }
            if (column !== pivot) {
                const row = matrix[pivot]
                matrix[pivot] = matrix[column]
                matrix[column] = row
                scales[pivot] = scales[column]
            }
            pivots[column] = pivot
            if (column !== 3) {
                const reciprocal = 1 / matrix[column][column]
                for (let row = column + 1; row < 4; row += 1) {
                    matrix[row][column] *= reciprocal
                }
            }
        }
        const solution = values.slice()
        let firstNonzero = -1
        for (let row = 0; row < 4; row += 1) {
            let value = solution[pivots[row]]
            solution[pivots[row]] = solution[row]
            if (firstNonzero >= 0) {
                for (let column = firstNonzero; column < row; column += 1) {
                    value -= matrix[row][column] * solution[column]
                }
            } else if (value !== 0) {
                firstNonzero = row
            }
            solution[row] = value
        }
        for (let row = 3; row >= 0; row -= 1) {
            let value = solution[row]
            for (let column = row + 1; column < 4; column += 1) {
                value -= matrix[row][column] * solution[column]
            }
            solution[row] = value / matrix[row][row]
        }
        return solution
    }

    /**
     * Evaluates ascending power coefficients with polynomial evaluation's Horner order.
     * @param {number[]} coefficients Coefficients used by the operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number|undefined} Value produced by the current power polynomial.
     */
    static #evaluatePowerPolynomial(coefficients, parameter) {
        let value = coefficients.at(-1)
        for (let index = coefficients.length - 2; index >= 0; index -= 1) {
            value = value * parameter + coefficients[index]
        }
        return value
    }

    /**
     * Selects the degree with Jacobi polynomial degree reduction's component error bounds.
     * @param {number[][]} coefficients Coefficients used by the operation.
     * @param {number} maximumDegree Maximum degree used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {number} Value.
     */
    static #reduceC1JacobiDegree(coefficients, maximumDegree, tolerance) {
        const errors = Array(coefficients[0].length).fill(0)
        for (let degree = coefficients.length - 1; degree >= 4; degree -= 1) {
            for (let axis = 0; axis < errors.length; axis += 1) {
                errors[axis] += Math.abs(coefficients[degree][axis]) * JACOBI_UNIFORM_NORMS[degree - 4]
            }
            if (C1CurveApproximation.#resolveEuclideanNorm(errors) > tolerance && degree <= maximumDegree) {
                return degree
            }
        }
        for (let degree = 3; degree >= 1; degree -= 1) {
            let magnitude = 0
            for (const value of coefficients[degree]) {
                magnitude += Math.abs(value)
            }
            if (magnitude > 1e-9) {
                return degree
            }
        }
        return 0
    }

    /**
     * Recomputes the reported bound in ascending coefficient order after degree reduction.
     * @param {number[][]} coefficients Coefficients used by the operation.
     * @param {number} degree Degree used by the operation.
     * @returns {number} C1 jacobi maximum error.
     */
    static #resolveC1JacobiMaximumError(coefficients, degree) {
        const errors = Array(coefficients[0].length).fill(0)
        for (let axis = 0; axis < errors.length; axis += 1) {
            for (let index = Math.max(4, degree + 1); index < coefficients.length; index += 1) {
                errors[axis] += Math.abs(coefficients[index][axis]) * JACOBI_UNIFORM_NORMS[index - 4]
            }
        }
        return C1CurveApproximation.#resolveEuclideanNorm(errors)
    }

    /**
     * Evaluates Euclidean norm without a hypot rescaling step.
     * @param {unknown} values Values used by the operation.
     * @returns {number} Euclidean norm.
     */
    static #resolveEuclideanNorm(values) {
        let squared = 0
        for (const value of values) {
            squared += value * value
        }
        return Math.sqrt(squared)
    }

    /**
     * Converts the constrained Jacobi basis with polynomial evaluation's separate even and odd matrices.
     * @param {number[][]} coefficients Coefficients used by the operation.
     * @param {number} degree Degree used by the operation.
     * @returns {unknown[][]} C1 jacobi to power.
     */
    static #convertC1JacobiToPower(coefficients, degree) {
        const dimension = coefficients[0].length
        const power = Array.from({ length: degree + 1 }, () => Array(dimension).fill(0))
        for (let parity = 0; parity < 2; parity += 1) {
            const halfDegree = Math.floor((degree - parity) / 2)
            for (let row = 0; row <= halfDegree; row += 1) {
                const offset = parity * 496 + row * 31 - (row + 1) * row / 2
                for (let axis = 0; axis < dimension; axis += 1) {
                    let value = 0
                    for (let column = row; column <= halfDegree; column += 1) {
                        value += C1_POWER_BASIS[offset + column] * coefficients[2 * column + parity][axis]
                    }
                    power[2 * row + parity][axis] = value
                }
            }
        }
        return power
    }

    /**
     * Converts the polynomial through B-spline curve evaluation's Schoenberg interpolation rather than a basis identity.
     * @param {number[]} coefficients Coefficients used by the operation.
     * @param {number} firstParameter First parameter used by the operation.
     * @param {number} lastParameter Last parameter used by the operation.
     * @returns {unknown} Value produced by the current power polynomial to poles.
     */
    static #convertPowerPolynomialToPoles(coefficients, firstParameter, lastParameter) {
        const degree = coefficients.length - 1
        if (degree === 0) {
            return [coefficients[0].slice()]
        }
        const dimension = coefficients[0].length
        const flatKnots = Array(degree + 1).fill(firstParameter).concat(Array(degree + 1).fill(lastParameter))
        const parameters = coefficients.map((unused, index) => {
            let value = 0
            for (let offset = 1; offset <= degree; offset += 1) {
                value += flatKnots[index + offset]
            }
            return value * (1 / degree)
        })
        const points = parameters.map((parameter) => {
            let normalized = parameter - firstParameter
            normalized /= lastParameter - firstParameter
            normalized = (1 - normalized) * -1 + normalized
            return Array.from({ length: dimension }, (unused, axis) => {
                return C1CurveApproximation.#evaluatePowerPolynomial(coefficients.map((row) => row[axis]), normalized)
            })
        })
        const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(
            degree + 1, degree, flatKnots, parameters, Array(degree + 1).fill(0), degree, degree
        )
        PcurveBandMatrix.factorBandMatrix(matrix, degree, degree)
        const axes = Array.from({ length: dimension }, (unused, axis) => {
            return PcurveBandMatrix.solveBandSystem(matrix, degree, degree, points.map((point) => point[axis]))
        })
        return points.map((unused, index) => axes.map((axis) => axis[index]))
    }
}
