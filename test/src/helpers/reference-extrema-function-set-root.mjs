import { ScalarMinimum } from '../../../src/brep/numeric/scalar-root-minimum.mjs'
import { solveSvd } from '../../../src/brep/numeric/svd.mjs'
import { solveTwoByTwoGauss } from '../../../src/brep/surfaces/bspline/extrema/extrema-gauss-solver.mjs'

/**
 * This baseline uses separate arrays for the nonlinear system solved in
 * src/brep/surfaces/bspline/extrema/extrema-function-set-root.mjs. Keep it unchanged; the trace
 * test compares both implementations call by call.
 */
export class ReferenceExtremaFunctionSetRoot {
    /**
     * Solves a two-variable nonlinear system with constrained descent and line searches.
     *
     * @param {number[]} seed Initial parameters.
     * @param {number[][]} bounds Full adaptor bounds.
     * @param {function} values Residual, Jacobian and unconstrained Newton direction evaluator.
     * @param {object} options Iteration and per-axis tolerance controls.
     * @returns {number[]|null} Converged parameters, or reference failure.
     */
    static solveExtremaFunctionSetRoot(seed, bounds, values, options = {}) {
        const tolerance = Array.isArray(options.parameterTolerance)
            ? options.parameterTolerance
            : [options.parameterTolerance ?? 1e-9, options.parameterTolerance ?? 1e-9]
        const inverseMaximumStep = bounds.map(([first, last]) => 1 / Math.max((Math.min(last, 2e100) - Math.max(first, -2e100)) / 4, 1e-9))
        let solution = seed.map((value, axis) => Math.min(Math.max(value, bounds[axis][0]), bounds[axis][1]))
        let savedSolution = solution.slice()
        let state
        let gradient
        let objective
        let gradientSquared
        let delta = [0, 0]
        let constraints = [false, false]
        let isNewSolution = false

        /**
         * Updates the reference line search objective state.
         * @param {number[]} parameter Parameter on the input curve, in its reference parameterization.
         * @returns {boolean} Whether the operation succeeds.
         */
        function evaluate(parameter) {
            state = values(parameter)
            if (!state || state.residual.some((component) => Math.abs(component) >= 1e100)) {
                return false
            }
            objective = 0.5 * ReferenceExtremaFunctionSetRoot.#dot(state.residual, state.residual)
            gradient = [
                state.jacobian[0][0] * state.residual[0] + state.jacobian[1][0] * state.residual[1],
                state.jacobian[0][1] * state.residual[0] + state.jacobian[1][1] * state.residual[1]
            ]
            gradientSquared = ReferenceExtremaFunctionSetRoot.#dot(gradient, gradient)
            return !gradient.some((component) => Math.abs(component) >= 1e100)
        }

        /**
         * Applies Bounds while preserving its original outside and new-solution flags.
         * @returns {boolean} Whether the operation succeeds.
         */
        function constrain() {
            delta = ReferenceExtremaFunctionSetRoot.#subtract(solution, savedSolution)
            isNewSolution = true
            constraints = [false, false]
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
         * Selects the reference Newton/least-squares or gradient direction.
         * @param {boolean} changeDirection Whether to change direction.
         * @param {boolean[]} [constrained] Constrained used by the operation.
         * @returns {{ direction: number[], derivative: number }} Value.
         */
        function searchDirection(changeDirection, constrained = [false, false]) {
            const freeAxes = [0, 1].filter((axis) => !constrained[axis])
            if (freeAxes.length === 0) {
                return { direction: [0, 0], derivative: 0 }
            }
            let direction = [0, 0]
            if (!changeDirection && freeAxes.length === 2) {
                const rightHandSide = state.residual.map((component) => -component)
                // The nonlinear solver drops singular directions by singular value decomposition after
                // the reference 1e-9 Gauss pivot test fails, before considering gradient descent.
                const solved = solveTwoByTwoGauss(state.jacobian, rightHandSide) ?? solveSvd(state.jacobian, rightHandSide)
                if (solved) {
                    direction = solved
                } else {
                    changeDirection = true
                }
            } else if (!changeDirection && freeAxes.length === 1) {
                const axis = freeAxes[0]
                let numerator = 0
                let denominator = 0
                for (let equation = 0; equation < 2; equation += 1) {
                    const derivative = state.jacobian[equation][axis]
                    numerator += derivative * -state.residual[equation]
                    denominator += derivative * derivative
                }
                // The constrained system uses Gaussian elimination for a least-squares solution. Its normal
                // matrix must pass the default 1e-20 pivot threshold for LU decomposition.
                // A smaller pivot causes the solver to use the gradient direction.
                if (denominator > 1e-20) {
                    direction[axis] = numerator / denominator
                } else {
                    changeDirection = true
                }
            }
            const ratio = Math.max(...freeAxes.map((axis) => Math.abs(direction[axis] * inverseMaximumStep[axis])))
            if (ratio > 1) {
                for (const axis of freeAxes) {
                    direction[axis] /= ratio
                }
            }
            let derivative = ReferenceExtremaFunctionSetRoot.#dot(direction, gradient)
            if (changeDirection || derivative >= -1e-32) {
                derivative = 0
                for (const axis of freeAxes) {
                    direction[axis] = -gradient[axis]
                    derivative += gradient[axis] * gradient[axis]
                }
                derivative = -derivative
            }
            return { direction, derivative }
        }

        /**
         * Checks the reference per-axis parameter-step convergence condition.
         * @param {number[]} previous Previous sequence in the calculation.
         * @returns {boolean} Value produced by the current operation.
         */
        function reached(previous) {
            return previous.every((value, axis) => Math.abs(value - solution[axis]) <= tolerance[axis])
        }

        /**
         * Supplies the residual-only callback used during reference line minimization.
         * @param {number} parameter Parameter on the input curve, in its reference parameterization.
         * @returns {unknown} Value produced by the current operation.
         */
        function value(parameter) {
            return options.value?.(parameter) ?? values(parameter)?.residual ?? null
        }

        /**
         * Records the final residual evaluation on each convergence path.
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
        const objectiveTolerance = ReferenceExtremaFunctionSetRoot.#numberEpsilon(objective)
        let changeDirection = false
        if (objective <= 1e-32 || gradientSquared <= 1e-64) {
            return finish(solution)
        }
        for (let iteration = 1; iteration <= (options.maxIterations ?? 100); iteration += 1) {
            const previousMinimum = objective
            const previousGradientSquared = gradientSquared
            const previousSolution = solution.slice()
            savedSolution = solution.slice()
            let { direction, derivative: directionalDerivative } = searchDirection(changeDirection)
            if (Math.abs(directionalDerivative) <= 1e-32) {
                return finish(solution, true)
            }
            let stepScale
            if (changeDirection) {
                stepScale = Math.min(gradientStep / Math.sqrt(Math.abs(directionalDerivative)), 1)
            } else {
                stepScale = 1
                gradientStep = (0.5 * stepScale) / Math.sqrt(ReferenceExtremaFunctionSetRoot.#dot(direction, direction))
            }
            solution = ReferenceExtremaFunctionSetRoot.#addScaled(solution, direction, stepScale)
            let outside = constrain()
            let savedGradient = gradient.slice()
            if (isNewSolution && !evaluate(solution)) {
                return finish(null)
            }
            if (objective <= 1e-32 || gradientSquared <= 1e-64) {
                return finish(solution)
            }
            if (outside || objective / previousMinimum > 0.005) {
                directionalDerivative = ReferenceExtremaFunctionSetRoot.#dot(gradient, direction)
                let oldObjective = previousMinimum
                let stop = false
                let descentIterations = 0
                if (!outside) {
                    while (objective / previousMinimum > 0.005 && !stop) {
                        if (objective < oldObjective && directionalDerivative < 0) {
                            descentIterations += 1
                            savedSolution = solution.slice()
                            oldObjective = objective
                            solution = ReferenceExtremaFunctionSetRoot.#addScaled(solution, direction, stepScale)
                            stop = constrain()
                            stepScale *= 1.7
                        } else {
                            if (objective >= oldObjective || objective >= previousMinimum) {
                                let minimum = { good: false, delta }
                                if (descentIterations === 0) {
                                    descentIterations += 1
                                    minimum = ReferenceExtremaFunctionSetRoot.#minimizeDirection(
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
                                    minimum = ReferenceExtremaFunctionSetRoot.#minimizeThreePoints(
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
                                    solution = ReferenceExtremaFunctionSetRoot.#addScaled(savedSolution, delta, 1)
                                    outside = constrain()
                                }
                                outside = false
                            }
                            stop = true
                        }
                        savedGradient = gradient.slice()
                        if (isNewSolution && !evaluate(solution)) {
                            return finish(null)
                        }
                        directionalDerivative = ReferenceExtremaFunctionSetRoot.#dot(gradient, direction)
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
                        savedSolution = solution.slice()
                        oldObjective = objective
                        const constrainedDirection = searchDirection(changeDirection, constraints)
                        direction = constrainedDirection.direction
                        directionalDerivative = constrainedDirection.derivative
                        if (directionalDerivative < -1e-32) {
                            if (changeDirection) {
                                stepScale = Math.min(gradientStep / Math.sqrt(-directionalDerivative), 1)
                            } else {
                                stepScale = 1
                                gradientStep = (0.5 * stepScale) / Math.sqrt(ReferenceExtremaFunctionSetRoot.#dot(direction, direction))
                            }
                            solution = ReferenceExtremaFunctionSetRoot.#addScaled(solution, direction, stepScale)
                            stillOutside = constrain()
                            savedGradient = gradient.slice()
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
                                savedSolution = solution.slice()
                                oldObjective = objective
                                solution = ReferenceExtremaFunctionSetRoot.#addScaled(solution, direction, stepScale)
                                stillOutside = constrain()
                            }
                            savedGradient = gradient.slice()
                            if (isNewSolution && !evaluate(solution)) {
                                return finish(null)
                            }
                            gradientStep = gradientSquared
                            directionalDerivative = ReferenceExtremaFunctionSetRoot.#dot(gradient, direction)
                            stop = directionalDerivative >= 0 || descentIterations >= 10 || stillOutside
                        }
                        stop = directionalDerivative >= 0 || descentIterations >= 10
                    }
                    if ((objective / previousMinimum > 0.005 && objective >= oldObjective) || objective >= previousMinimum) {
                        const minimum = ReferenceExtremaFunctionSetRoot.#minimizeDirection(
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
                            solution = ReferenceExtremaFunctionSetRoot.#addScaled(savedSolution, delta, 1)
                            outside = constrain()
                            if (isNewSolution && !evaluate(solution)) {
                                return finish(null)
                            }
                        }
                        directionalDerivative = ReferenceExtremaFunctionSetRoot.#dot(gradient, direction)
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
            ReferenceExtremaFunctionSetRoot.#dot(gradient, direction),
            ReferenceExtremaFunctionSetRoot.#dot(nextGradient, direction),
            tolerance1d,
            (parameter) => value(ReferenceExtremaFunctionSetRoot.#addScaled(point, direction, parameter)),
            ReferenceExtremaFunctionSetRoot.#dot(gradient, gradient)
        )
        return {
            good: minimum.good,
            delta: minimum.good ? direction.map((component) => component * minimum.delta) : direction
        }
    }

    /**
     * Applies the reference three-point line minimum along the preceding descent direction.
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
        delta = ReferenceExtremaFunctionSetRoot.#subtract(middle, first)
        const length = Math.sqrt(ReferenceExtremaFunctionSetRoot.#dot(delta, delta))
        if (length <= 1e-16) {
            return { good: false, delta }
        }
        const lastDirection = ReferenceExtremaFunctionSetRoot.#subtract(last, middle)
        const upper = Math.sqrt(ReferenceExtremaFunctionSetRoot.#dot(lastDirection, lastDirection)) * (1 / length)
        if (upper < 1e-2) {
            return { good: false, delta }
        }
        const minimum = ScalarMinimum.byBrent(
            (parameter) => {
                const residual = value(ReferenceExtremaFunctionSetRoot.#addScaled(middle, delta, parameter))
                return residual?.some((component) => Math.abs(component) >= 1e100)
                    ? null
                    : 0.5 * ReferenceExtremaFunctionSetRoot.#dot(residual, residual)
            },
            -1,
            0,
            upper,
            tolerance1d
        )
        const good = minimum !== null && minimum.value < initial
        return {
            good,
            delta: good ? delta.map((component) => component * minimum.parameter) : delta
        }
    }

    /**
     * Multiplies a direction before adding its origin, preserving reference statement order.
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
     * Computes a two-component dot product in reference accumulation order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #dot(first, second) {
        return first[0] * second[0] + first[1] * second[1]
    }

    /**
     * Returns local floating-point spacing for the initial objective.
     * @param {number} value Input value to evaluate or validate.
     * @returns {number} Value.
     */
    static #numberEpsilon(value) {
        const storage = new DataView(new ArrayBuffer(8))
        storage.setFloat64(0, value)
        storage.setBigUint64(0, storage.getBigUint64(0) + 1n)
        return storage.getFloat64(0) - value
    }
}
