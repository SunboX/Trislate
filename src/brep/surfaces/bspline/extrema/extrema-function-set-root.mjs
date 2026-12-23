import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { ScalarMinimum } from '../../../numeric/scalar-roots.mjs'
import { solveSvd } from '../../../numeric/svd.mjs'

/**
 * Applies global curve distance search's degree-one B-spline knot-interval search.
 *
 * The solver visits complete knot spans for piecewise linear curves, independently of the C2
 * interval logic used for higher degrees. Its first-span and last-span adjustments are an
 * if/else-if pair, so a single open span retains the natural upper knot after lower extension.
 *
 * @param {object} curve Degree-one B-spline curve.
 * @param {number[]} point Projection point.
 * @param {number[]} bounds Curve-adaptor interval, including any projection extension.
 * @param {number} tolerance Curve parameter resolution.
 * @param {(bounds: number[]) => number[]} findRoots Stationary-distance root finder.
 * @param {(parameter: number) => object|null} evaluateRoot Curve root evaluator.
 * @returns {{parameter: number, point: number[], residual: number, distance: number}|null} Closest minimum.
 */
export function resolveLinearBsplineCurveExtremum(curve, point, bounds, tolerance, findRoots, evaluateRoot) {
    const knots = [...new Set(curve.knotVector)].filter((value) => value >= curve.domain[0] && value <= curve.domain[1])
    if (knots.length < 2) {
        return null
    }
    const [lower, upper] = bounds
    const coincidenceToleranceSquared = 1e-7 * 1e-7
    const knotTolerance = (upper - lower) * 1e-9
    const period = curve.domain[1] - curve.domain[0]
    let periodJump = 0
    if (curve.periodic && period > 0) {
        let periodShift = Math.trunc((lower - knots[0]) / period)
        if (lower < knots[0] - knotTolerance) {
            periodShift -= 1
        }
        periodJump = period * periodShift
    }
    let firstUsedKnot = 0
    let lastUsedKnot = knots.length - 1
    for (let index = 0; index < knots.length && lower >= knots[index] + periodJump - knotTolerance; index += 1) {
        firstUsedKnot = index
    }
    for (let index = knots.length - 1; index >= 0 && upper <= knots[index] + periodJump + knotTolerance; index -= 1) {
        lastUsedKnot = index
    }
    if (firstUsedKnot === lastUsedKnot) {
        firstUsedKnot = 0
        lastUsedKnot = 1
    }

    const minima = []
    let nearestKnot = null
    let previousEndDistance = Infinity
    for (let index = firstUsedKnot; index < lastUsedKnot; index += 1) {
        let first = knots[index] + periodJump
        let last = knots[index + 1] + periodJump
        if (index === firstUsedKnot) {
            first = lower
        } else if (index === lastUsedKnot - 1) {
            last = upper
        }
        const firstPoint = BsplineCurve.evaluateDerivatives(curve, first, 0, { clampParameter: false })[0]
        const lastPoint = BsplineCurve.evaluateDerivatives(curve, last, 0, { clampParameter: false })[0]
        const firstOffset = Vector3.subtract(firstPoint, point)
        const lastOffset = Vector3.subtract(lastPoint, point)
        const reversedChord = Vector3.subtract(firstPoint, lastPoint)
        const firstDerivative = Vector3.dot(reversedChord, firstOffset)
        const lastDerivative = Vector3.dot(reversedChord, lastOffset)
        const firstDistance = index === firstUsedKnot ? GeometryMath.pointDistanceSquared(point, firstPoint) : previousEndDistance
        if (index !== firstUsedKnot && (!nearestKnot || firstDistance < nearestKnot.distance)) {
            nearestKnot = { parameter: first, point: firstPoint, residual: 0, distance: firstDistance }
        }
        previousEndDistance = GeometryMath.pointDistanceSquared(point, lastPoint)
        if (
            !(Math.abs(firstDerivative) < 1e100) ||
            !(Math.abs(lastDerivative) < 1e100) ||
            !(firstDerivative * lastDerivative <= 0 || Math.min(firstDistance, previousEndDistance) < 100 * coincidenceToleranceSquared ||
                2 * Math.min(Math.abs(firstDerivative), Math.abs(lastDerivative)) < 1e-7)
        ) {
            continue
        }
        for (let parameter of findRoots([first, last])) {
            if (curve.periodic && period > 0) {
                while (parameter < lower) {
                    parameter += period
                }
                while (parameter > lower + period) {
                    parameter -= period
                }
            }
            const state = evaluateRoot(parameter)
            if (state?.derivative > 0 && parameter >= lower - tolerance && parameter <= upper + tolerance) {
                minima.push({ parameter, point: state.point, residual: state.residual, distance: GeometryMath.pointDistanceSquared(point, state.point) })
            }
        }
    }
    if (
        nearestKnot &&
        minima.every((entry) => nearestKnot.distance < entry.distance && Math.abs(entry.parameter - nearestKnot.parameter) > tolerance)
    ) {
        minima.push(nearestKnot)
    }
    return minima.reduce((best, entry) => !best || entry.distance < best.distance ? entry : best, null)
}

// Synchronous LU work storage of solveTwoByTwoGauss. The solver calls no callback and never
// re-enters, every slot is written before it is read, and nothing of it is returned.
const luFirstRow = [0, 0]
const luSecondRow = [0, 0]
const luRows = [luFirstRow, luSecondRow]
const luRowScale = [0, 0]
const luIndexes = [0, 0]

/**
 * Solves a two-by-two system with the scaled-pivot LU statement order.
 * The decomposition runs in module-owned work storage; the inputs are only read.
 *
 * @param {number[][]} matrix Two-by-two coefficient matrix, row by row. Not modified or retained.
 * @param {number[]} rightHandSide Two-component right-hand side. Not modified or retained.
 * @returns {number[]|null} Newly allocated solution owned by the caller, or null for a singular pivot.
 * @private
 */
export function solveTwoByTwoGauss(matrix, rightHandSide) {
    const firstRow = matrix[0]
    const secondRow = matrix[1]
    if (firstRow.length !== 2 || secondRow.length !== 2) {
        return solveCopiedTwoByTwoGauss([firstRow.slice(), secondRow.slice()], [0, 0], [0, 0], rightHandSide)
    }
    // The pivoting below swaps the two row slots, so both are rebound on every call.
    luFirstRow[0] = firstRow[0]
    luFirstRow[1] = firstRow[1]
    luSecondRow[0] = secondRow[0]
    luSecondRow[1] = secondRow[1]
    luRows[0] = luFirstRow
    luRows[1] = luSecondRow
    return solveCopiedTwoByTwoGauss(luRows, luRowScale, luIndexes, rightHandSide)
}

/**
 * Runs the scaled-pivot LU decomposition and the two substitutions on a private matrix copy.
 *
 * @param {number[][]} lu Private copy of the coefficient rows; decomposed and row-swapped in place.
 * @param {number[]} rowScale Two-slot work array; receives the implicit row scales.
 * @param {number[]} indexes Two-slot work array; receives the pivot row per column.
 * @param {number[]} rightHandSide Two-component right-hand side. Not modified.
 * @returns {number[]|null} Newly allocated solution, or null for a singular pivot.
 */
function solveCopiedTwoByTwoGauss(lu, rowScale, indexes, rightHandSide) {
    rowScale[0] = 1 / Math.max(Math.abs(lu[0][0]), Math.abs(lu[0][1]))
    rowScale[1] = 1 / Math.max(Math.abs(lu[1][0]), Math.abs(lu[1][1]))
    if (!Number.isFinite(rowScale[0]) || !Number.isFinite(rowScale[1])) {
        return null
    }

    indexes[0] = 0
    indexes[1] = 0
    for (let column = 0; column < 2; column += 1) {
        for (let row = 0; row < column; row += 1) {
            let sum = lu[row][column]
            for (let inner = 0; inner < row; inner += 1) {
                sum -= lu[row][inner] * lu[inner][column]
            }
            lu[row][column] = sum
        }

        let largest = 0
        let pivotRow = column
        for (let row = column; row < 2; row += 1) {
            let sum = lu[row][column]
            for (let inner = 0; inner < column; inner += 1) {
                sum -= lu[row][inner] * lu[inner][column]
            }
            lu[row][column] = sum
            const scaled = rowScale[row] * Math.abs(sum)
            if (scaled < largest) {
                continue
            }
            largest = scaled
            pivotRow = row
        }
        if (column !== pivotRow) {
            const row = lu[pivotRow]
            lu[pivotRow] = lu[column]
            lu[column] = row
            rowScale[pivotRow] = rowScale[column]
        }
        indexes[column] = pivotRow
        if (Math.abs(lu[column][column]) <= 1e-9) {
            return null
        }
        if (column !== 1) {
            const inversePivot = 1 / lu[column][column]
            lu[1][column] *= inversePivot
        }
    }

    const solution = rightHandSide.slice()
    let firstNonzero = 0
    for (let row = 0; row < 2; row += 1) {
        const pivotRow = indexes[row]
        let sum = solution[pivotRow]
        solution[pivotRow] = solution[row]
        if (firstNonzero !== 0) {
            for (let column = firstNonzero - 1; column < row; column += 1) {
                sum -= lu[row][column] * solution[column]
            }
        } else if (sum !== 0) {
            firstNonzero = row + 1
        }
        solution[row] = sum
    }
    for (let row = 1; row >= 0; row -= 1) {
        let sum = solution[row]
        for (let column = row + 1; column < 2; column += 1) {
            sum -= lu[row][column] * solution[column]
        }
        solution[row] = sum / lu[row][row]
    }
    return solution
}

/** Solves the surface extrema system with bounded iteration. */
export class ExtremaFunctionSetRoot {
    /**
     * Applies nonlinear system solver for two unknowns, including constrained descent and line searches.
     *
     * @param {number[]} seed Initial parameters.
     * @param {number[][]} bounds Full adaptor bounds.
     * @param {(parameter: number[]) => ({residual: number[], jacobian: number[][]}|null)} values Residual and Jacobian
     * evaluator. Only `residual` and `jacobian` of its result are read; the parameter array it receives is never
     * modified afterwards and may be the array returned to the caller.
     * @param {object} options Iteration and per-axis tolerance controls.
     * @returns {number[]|null} Converged parameters, or failure.
     */
    static solveExtremaFunctionSetRoot(seed, bounds, values, options = {}) {
        const tolerance = Array.isArray(options.parameterTolerance)
            ? options.parameterTolerance
            : [options.parameterTolerance ?? 1e-9, options.parameterTolerance ?? 1e-9]
        const inverseMaximumStep = bounds.map(([first, last]) => 1 / Math.max((Math.min(last, 2e100) - Math.max(first, -2e100)) / 4, 1e-9))
        let solution = seed.map((value, axis) => Math.min(Math.max(value, bounds[axis][0]), bounds[axis][1]))
        // Parameter vectors are replaced, never edited, once another name refers to them: the only in-place
        // writes happen in constrain() on the vector #addScaled created immediately before. Saved and previous
        // solutions and the saved gradient therefore share their source arrays without a copy.
        let savedSolution = solution
        let state
        let gradient
        let objective
        let gradientSquared
        let delta = [0, 0]
        // Reset in place by constrain(); read only synchronously by searchDirection().
        const constraints = [false, false]
        let isNewSolution = false
        // Directional derivative of the last searchDirection() call, its second result.
        let searchDerivative = 0

        /**
         * Updates the line search objective state.
         * @param {number[]} parameter Parameter on the input curve, in its own parameterization.
         * @returns {boolean} Whether the operation succeeds.
         */
        function evaluate(parameter) {
            state = values(parameter)
            if (!state || ExtremaFunctionSetRoot.#exceedsLimit(state.residual)) {
                return false
            }
            objective = 0.5 * ExtremaFunctionSetRoot.#dot(state.residual, state.residual)
            gradient = [
                state.jacobian[0][0] * state.residual[0] + state.jacobian[1][0] * state.residual[1],
                state.jacobian[0][1] * state.residual[0] + state.jacobian[1][1] * state.residual[1]
            ]
            gradientSquared = ExtremaFunctionSetRoot.#dot(gradient, gradient)
            return !(Math.abs(gradient[0]) >= 1e100 || Math.abs(gradient[1]) >= 1e100)
        }

        /**
         * Constrains the step while retaining the outside and new-solution flags.
         * @returns {boolean} Whether the operation succeeds.
         */
        function constrain() {
            delta = ExtremaFunctionSetRoot.#subtract(solution, savedSolution)
            isNewSolution = true
            constraints[0] = false
            constraints[1] = false
            let outside = false
            let ratio = 1
            for (let axis = 0; axis < 2; axis += 1) {
                if (bounds[axis][0] === bounds[axis][1]) {
                    outside = constraints[axis] = true
                } else if (solution[axis] < bounds[axis][0]) {
                    outside = constraints[axis] = true
                    if (-delta[axis] > tolerance[axis]) {
                        ratio = Math.min(ratio, (bounds[axis][0] - savedSolution[axis]) / delta[axis])
                    }
                } else if (solution[axis] > bounds[axis][1]) {
                    outside = constraints[axis] = true
                    if (delta[axis] > tolerance[axis]) {
                        ratio = Math.min(ratio, (bounds[axis][1] - savedSolution[axis]) / delta[axis])
                    }
                }
            }
            if (outside) {
                if (ratio === 0) {
                    isNewSolution = false
                    solution = savedSolution.slice()
                    delta = [0, 0]
                } else {
                    for (let axis = 0; axis < 2; axis += 1) {
                        delta[axis] *= ratio
                        solution[axis] = savedSolution[axis] + delta[axis]
                        if (solution[axis] < bounds[axis][0]) {
                            solution[axis] = bounds[axis][0]
                            delta[axis] = solution[axis] - savedSolution[axis]
                        } else if (solution[axis] > bounds[axis][1]) {
                            solution[axis] = bounds[axis][1]
                            delta[axis] = solution[axis] - savedSolution[axis]
                        }
                    }
                }
            }
            return outside
        }

        /**
         * Selects the Newton/least-squares or gradient direction and stores its directional derivative
         * in `searchDerivative`.
         * @param {boolean} changeDirection Whether to change direction.
         * @param {boolean[]} [constrained] Per-axis constraint flags, read before returning; omitted when both axes are free.
         * @returns {number[]} Newly allocated two-component direction owned by the caller.
         */
        function searchDirection(changeDirection, constrained) {
            const firstFree = !constrained?.[0]
            const secondFree = !constrained?.[1]
            const freeCount = (firstFree ? 1 : 0) + (secondFree ? 1 : 0)
            if (freeCount === 0) {
                searchDerivative = 0
                return [0, 0]
            }
            let direction
            if (!changeDirection && freeCount === 2) {
                const residual = state.residual
                const rightHandSide =
                    Array.isArray(residual) && residual.length === 2
                        ? [-residual[0], -residual[1]]
                        : residual.map((component) => -component)
                // nonlinear system solver forgets singular directions through singular value decomposition after
                // the 1e-9 Gauss pivot test fails, before considering gradient descent.
                const solved = solveTwoByTwoGauss(state.jacobian, rightHandSide) ?? solveSvd(state.jacobian, rightHandSide)
                if (solved) {
                    direction = solved
                } else {
                    direction = [0, 0]
                    changeDirection = true
                }
            } else {
                direction = [0, 0]
                if (!changeDirection && freeCount === 1) {
                    const axis = firstFree ? 0 : 1
                    let numerator = 0
                    let denominator = 0
                    for (let equation = 0; equation < 2; equation += 1) {
                        const derivative = state.jacobian[equation][axis]
                        numerator += derivative * -state.residual[equation]
                        denominator += derivative * derivative
                    }
                    // The constrained least-squares solve uses Gaussian elimination. The normal
                    // matrix requires a minimum pivot of 1e-20 to complete LU factorization.
                    // Fall back to the gradient direction if a pivot falls below that threshold.
                    if (denominator > 1e-20) {
                        direction[axis] = numerator / denominator
                    } else {
                        changeDirection = true
                    }
                }
            }
            // Largest step fraction over the free axes, visited in axis order.
            let ratio
            if (freeCount === 2) {
                ratio = Math.max(Math.abs(direction[0] * inverseMaximumStep[0]), Math.abs(direction[1] * inverseMaximumStep[1]))
            } else if (firstFree) {
                ratio = Math.abs(direction[0] * inverseMaximumStep[0])
            } else {
                ratio = Math.abs(direction[1] * inverseMaximumStep[1])
            }
            if (ratio > 1) {
                if (firstFree) {
                    direction[0] /= ratio
                }
                if (secondFree) {
                    direction[1] /= ratio
                }
            }
            let derivative = ExtremaFunctionSetRoot.#dot(direction, gradient)
            if (changeDirection || derivative >= -1e-32) {
                derivative = 0
                if (firstFree) {
                    direction[0] = -gradient[0]
                    derivative += gradient[0] * gradient[0]
                }
                if (secondFree) {
                    direction[1] = -gradient[1]
                    derivative += gradient[1] * gradient[1]
                }
                derivative = -derivative
            }
            searchDerivative = derivative
            return direction
        }

        /**
         * Checks the per-axis parameter-step convergence condition.
         * @param {number[]} previous Previous sequence in the calculation.
         * @returns {boolean} Value produced by the current operation.
         */
        function reached(previous) {
            if (previous.length === 2) {
                return Math.abs(previous[0] - solution[0]) <= tolerance[0] && Math.abs(previous[1] - solution[1]) <= tolerance[1]
            }
            return previous.every((value, axis) => Math.abs(value - solution[axis]) <= tolerance[axis])
        }

        /**
         * Supplies the residual-only callback used during line minimization.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {unknown} Value produced by the current operation.
         */
        function value(parameter) {
            return options.value?.(parameter) ?? values(parameter)?.residual ?? null
        }

        /**
         * Records the solver state, including the final residual updates at convergence.
         * @param {number[]} result Result used by the operation.
         * @param {boolean} [refreshValue=false] Whether to refresh value.
         * @returns {number[]} Value produced by the current operation.
         */
        function finish(result, refreshValue = false) {
            if (options.onStateNumber) {
                if (refreshValue && result) {
                    value(result)
                }
                options.onStateNumber()
            }
            return result
        }

        if (!evaluate(solution)) {
            return finish(null)
        }
        let gradientStep = gradientSquared
        const history = [Math.max(objective, 1e-16)]
        const objectiveTolerance = ExtremaFunctionSetRoot.#numberEpsilon(objective)
        let changeDirection = false
        if (objective <= 1e-32 || gradientSquared <= 1e-64) {
            return finish(solution)
        }
        for (let iteration = 1; iteration <= (options.maxIterations ?? 100); iteration += 1) {
            const previousMinimum = objective
            const previousGradientSquared = gradientSquared
            const previousSolution = solution
            savedSolution = solution
            let direction = searchDirection(changeDirection)
            let directionalDerivative = searchDerivative
            if (Math.abs(directionalDerivative) <= 1e-32) {
                return finish(solution, true)
            }
            let stepScale
            if (changeDirection) {
                stepScale = Math.min(gradientStep / Math.sqrt(Math.abs(directionalDerivative)), 1)
            } else {
                stepScale = 1
                gradientStep = (0.5 * stepScale) / Math.sqrt(ExtremaFunctionSetRoot.#dot(direction, direction))
            }
            solution = ExtremaFunctionSetRoot.#addScaled(solution, direction, stepScale)
            let outside = constrain()
            let savedGradient = gradient
            if (isNewSolution && !evaluate(solution)) {
                return finish(null)
            }
            if (objective <= 1e-32 || gradientSquared <= 1e-64) {
                return finish(solution)
            }
            if (outside || objective / previousMinimum > 0.005) {
                directionalDerivative = ExtremaFunctionSetRoot.#dot(gradient, direction)
                let oldObjective = previousMinimum
                let stop = false
                let descentIterations = 0
                if (!outside) {
                    while (objective / previousMinimum > 0.005 && !stop) {
                        if (objective < oldObjective && directionalDerivative < 0) {
                            descentIterations += 1
                            savedSolution = solution
                            oldObjective = objective
                            solution = ExtremaFunctionSetRoot.#addScaled(solution, direction, stepScale)
                            stop = constrain()
                            stepScale *= 1.7
                        } else {
                            if (objective >= oldObjective || objective >= previousMinimum) {
                                let minimum = { good: false, delta }
                                if (descentIterations === 0) {
                                    descentIterations += 1
                                    minimum = ExtremaFunctionSetRoot.#minimizeDirection(
                                        savedSolution,
                                        delta,
                                        oldObjective,
                                        objective,
                                        savedGradient,
                                        gradient,
                                        tolerance,
                                        value
                                    )
                                } else if (changeDirection || descentIterations > 1 || oldObjective > previousMinimum) {
                                    descentIterations += 1
                                    minimum = ExtremaFunctionSetRoot.#minimizeThreePoints(
                                        previousSolution,
                                        savedSolution,
                                        solution,
                                        oldObjective,
                                        delta,
                                        tolerance,
                                        value
                                    )
                                }
                                delta = minimum.delta
                                if (!minimum.good) {
                                    solution = savedSolution.slice()
                                    objective = oldObjective
                                } else {
                                    solution = ExtremaFunctionSetRoot.#addScaled(savedSolution, delta, 1)
                                    outside = constrain()
                                }
                                outside = false
                            }
                            stop = true
                        }
                        savedGradient = gradient
                        if (isNewSolution && !evaluate(solution)) {
                            return finish(null)
                        }
                        directionalDerivative = ExtremaFunctionSetRoot.#dot(gradient, direction)
                        if (Math.abs(directionalDerivative) <= 1e-32) {
                            return finish(objective > oldObjective ? savedSolution : solution, true)
                        }
                        if (descentIterations >= 100) {
                            stop = true
                        }
                    }
                }
                if (outside) {
                    stop = objective > 1.001 * oldObjective
                    let stillOutside = outside
                    descentIterations = 0
                    while (stillOutside && (objective < oldObjective || descentIterations === 0) && !stop) {
                        descentIterations += 1
                        savedSolution = solution
                        oldObjective = objective
                        direction = searchDirection(changeDirection, constraints)
                        directionalDerivative = searchDerivative
                        if (directionalDerivative < -1e-32) {
                            if (changeDirection) {
                                stepScale = Math.min(gradientStep / Math.sqrt(-directionalDerivative), 1)
                            } else {
                                stepScale = 1
                                gradientStep = (0.5 * stepScale) / Math.sqrt(ExtremaFunctionSetRoot.#dot(direction, direction))
                            }
                            solution = ExtremaFunctionSetRoot.#addScaled(solution, direction, stepScale)
                            stillOutside = constrain()
                            savedGradient = gradient
                            if (isNewSolution && !evaluate(solution)) {
                                return finish(null)
                            }
                            gradientStep = gradientSquared
                        } else {
                            stop = true
                        }
                        while (objective / previousMinimum > 0.005 && objective < oldObjective && !stop) {
                            descentIterations += 1
                            if (objective < oldObjective && directionalDerivative < 0) {
                                savedSolution = solution
                                oldObjective = objective
                                solution = ExtremaFunctionSetRoot.#addScaled(solution, direction, stepScale)
                                stillOutside = constrain()
                            }
                            savedGradient = gradient
                            if (isNewSolution && !evaluate(solution)) {
                                return finish(null)
                            }
                            gradientStep = gradientSquared
                            directionalDerivative = ExtremaFunctionSetRoot.#dot(gradient, direction)
                            stop = directionalDerivative >= 0 || descentIterations >= 10 || stillOutside
                        }
                        stop = directionalDerivative >= 0 || descentIterations >= 10
                    }
                    if ((objective / previousMinimum > 0.005 && objective >= oldObjective) || objective >= previousMinimum) {
                        const minimum = ExtremaFunctionSetRoot.#minimizeDirection(
                            savedSolution,
                            delta,
                            oldObjective,
                            objective,
                            savedGradient,
                            gradient,
                            tolerance,
                            value
                        )
                        delta = minimum.delta
                        if (!minimum.good) {
                            solution = savedSolution.slice()
                            outside = false
                        } else {
                            solution = ExtremaFunctionSetRoot.#addScaled(savedSolution, delta, 1)
                            outside = constrain()
                            if (isNewSolution && !evaluate(solution)) {
                                return finish(null)
                            }
                        }
                        directionalDerivative = ExtremaFunctionSetRoot.#dot(gradient, direction)
                    }
                }
            }
            history[iteration] = objective
            const verify =
                changeDirection || (iteration > 1 ? history[iteration - 1] < 1e-4 * history[iteration - 2] : objective < 1e-6 * history[0])
            if (verify && reached(previousSolution)) {
                return finish(previousMinimum < objective ? savedSolution : solution, true)
            }
            if (objective - previousMinimum <= objectiveTolerance) {
                if (iteration > 5) {
                    if (objective >= 0.95 * history[iteration - 5]) {
                        if (!changeDirection) {
                            changeDirection = true
                        } else {
                            return finish(solution)
                        }
                    } else {
                        changeDirection = false
                    }
                } else {
                    changeDirection = false
                }
                if (gradientSquared > 0.9 * previousGradientSquared && objective > 0.5 * previousMinimum) {
                    changeDirection = true
                }
                if (!changeDirection && !verify && reached(previousSolution)) {
                    return finish(solution, true)
                }
            } else if (!changeDirection) {
                changeDirection = true
                solution = previousSolution
                if (!evaluate(solution)) {
                    return finish(null)
                }
            } else {
                return finish(null)
            }
        }
        return finish(null)
    }

    /**
     * Applies two-point line search through its scalar line parameter.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number[]} direction Direction used by the operation.
     * @param {unknown} initial Initial used by the operation.
     * @param {unknown} proposed Proposed used by the operation.
     * @param {unknown} gradient Gradient used by the operation.
     * @param {unknown} nextGradient Next gradient used by the operation.
     * @param {unknown[]} tolerance Comparison tolerance in the same space as the tested values.
     * @param {(parameter: unknown) => unknown} value Input value to evaluate or validate.
     * @returns {{ good: boolean, delta: unknown }} Value.
     */
    static #minimizeDirection(point, direction, initial, proposed, gradient, nextGradient, tolerance, value) {
        let tolerance1d = 1.1
        for (let axis = 0; axis < 2; axis += 1) {
            if (Math.abs(direction[axis]) > 1e-20) {
                tolerance1d = Math.min(tolerance1d, tolerance[axis] / Math.abs(direction[axis]))
            }
        }
        const minimum = ScalarMinimum.byDirection(
            0,
            1,
            initial,
            proposed,
            ExtremaFunctionSetRoot.#dot(gradient, direction),
            ExtremaFunctionSetRoot.#dot(nextGradient, direction),
            tolerance1d,
            (parameter) => value(ExtremaFunctionSetRoot.#addScaled(point, direction, parameter)),
            ExtremaFunctionSetRoot.#dot(gradient, gradient)
        )
        return { good: minimum.good, delta: minimum.good ? direction.map((component) => component * minimum.delta) : direction }
    }

    /**
     * Applies the three-point line minimum along the preceding descent direction.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} middle Middle used by the operation.
     * @param {number[]} last Last sequence in the calculation.
     * @param {unknown} initial Initial used by the operation.
     * @param {number[]} delta Delta used by the operation.
     * @param {unknown[]} tolerance Comparison tolerance in the same space as the tested values.
     * @param {(parameter: unknown) => unknown} value Input value to evaluate or validate.
     * @returns {{ good: boolean, delta: unknown }} Value.
     */
    static #minimizeThreePoints(first, middle, last, initial, delta, tolerance, value) {
        let tolerance1d = 2.1
        for (let axis = 0; axis < 2; axis += 1) {
            if (Math.abs(delta[axis]) > 1e-16) {
                tolerance1d = Math.min(tolerance1d, tolerance[axis] / Math.abs(delta[axis]))
            }
        }
        if (tolerance1d > 1.9) {
            return { good: false, delta }
        }
        tolerance1d /= 3
        delta = ExtremaFunctionSetRoot.#subtract(middle, first)
        const length = Math.sqrt(ExtremaFunctionSetRoot.#dot(delta, delta))
        if (length <= 1e-16) {
            return { good: false, delta }
        }
        const lastDirection = ExtremaFunctionSetRoot.#subtract(last, middle)
        const upper = Math.sqrt(ExtremaFunctionSetRoot.#dot(lastDirection, lastDirection)) * (1 / length)
        if (upper < 1e-2) {
            return { good: false, delta }
        }
        const minimum = ScalarMinimum.byBrent(
            (parameter) => {
                const residual = value(ExtremaFunctionSetRoot.#addScaled(middle, delta, parameter))
                return residual?.some((component) => Math.abs(component) >= 1e100) ? null : 0.5 * ExtremaFunctionSetRoot.#dot(residual, residual)
            },
            -1,
            0,
            upper,
            tolerance1d
        )
        const good = minimum !== null && minimum.value < initial
        return { good, delta: good ? delta.map((component) => component * minimum.parameter) : delta }
    }

    /**
     * Multiplies a direction before adding its origin, preserving statement order.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number[]} direction Direction used by the operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {number[]} Value produced by the current operation.
     */
    static #addScaled(point, direction, scale) {
        return [point[0] + scale * direction[0], point[1] + scale * direction[1]]
    }

    /**
     * Subtracts two parameter vectors.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number[]} Value.
     */
    static #subtract(first, second) {
        return [first[0] - second[0], first[1] - second[1]]
    }

    /**
     * Computes a two-component dot product in accumulation order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #dot(first, second) {
        return first[0] * second[0] + first[1] * second[1]
    }

    /**
     * Tests the 1e100 overflow guard on a residual vector.
     * @param {number[]} components Residual components; two for the system, any count is accepted.
     * @returns {boolean} Whether a component magnitude reaches 1e100.
     */
    static #exceedsLimit(components) {
        if (components.length === 2) {
            return Math.abs(components[0]) >= 1e100 || Math.abs(components[1]) >= 1e100
        }
        return components.some((component) => Math.abs(component) >= 1e100)
    }

    // Eight-byte view for #numberEpsilon; written and read within one synchronous call.
    static #epsilonStorage = new DataView(new ArrayBuffer(8))

    /**
     * Returns local floating-point spacing for the initial objective.
     * @param {number} value Input value to evaluate or validate.
     * @returns {number} Value.
     */
    static #numberEpsilon(value) {
        const storage = ExtremaFunctionSetRoot.#epsilonStorage
        storage.setFloat64(0, value)
        storage.setBigUint64(0, storage.getBigUint64(0) + 1n)
        return storage.getFloat64(0) - value
    }
}
