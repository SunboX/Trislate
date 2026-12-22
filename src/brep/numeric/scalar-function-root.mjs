import { ScalarMinimum } from './scalar-root-minimum.mjs'

/**
 * Solves a single scalar equation by specializing the nonlinear system solver.
 * The scalar specialization retains line searches and failed-root status;
 * reaching a bound constrains its only unknown and cannot create a free-axis step.
 *
 * @param {object} fn Scalar function exposing value and values callbacks.
 * @param {number} seed Initial parameter.
 * @param {number[]} bounds Full adaptor parameter domain.
 * @param {number} [tolerance=1e-10] Per-parameter root tolerance.
 * @returns {number|null} Converged root or null for solver failure.
 */
export function solveScalarFunctionRoot(fn, seed, bounds, tolerance = 1e-10) {
    // Nonlinear system solver applies these checks in order, even for reversed bounds.
    let solution = seed <= bounds[0] ? bounds[0] : seed > bounds[1] ? bounds[1] : seed
    const inverseMaximumStep = 1 / Math.max((Math.min(bounds[1], 2e100) - Math.max(bounds[0], -2e100)) / 4, 1e-9)
    let residual
    let derivative
    let gradient
    let objective
    let gradientSquared
    let delta = 0
    let savedSolution = solution
    let isNewSolution = false

    /**
     * Computes the line search objective, derivative and gradient.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {boolean} Whether the operation succeeds.
     */
    function evaluate(parameter) {
        const system = fn.values(parameter)
        if (!system || Math.abs(system.value) >= 1e100) {
            return false
        }
        residual = system.value
        derivative = system.derivative
        objective = 0.5 * (residual * residual)
        gradient = derivative * residual
        if (Math.abs(gradient) >= 1e100) {
            return false
        }
        gradientSquared = gradient * gradient
        return true
    }

    /**
     * Restricts the proposed point to its bounds and records whether it lay outside.
     * @returns {boolean} Whether the operation succeeds.
     */
    function constrain() {
        delta = solution - savedSolution
        isNewSolution = true
        let outside = false
        let ratio = 1
        if (bounds[0] === bounds[1]) {
            outside = true
        } else if (solution < bounds[0]) {
            outside = true
            if (-delta > tolerance) {
                ratio = Math.min(ratio, (bounds[0] - savedSolution) / delta)
            }
        } else if (solution > bounds[1]) {
            outside = true
            if (delta > tolerance) {
                ratio = Math.min(ratio, (bounds[1] - savedSolution) / delta)
            }
        }
        if (outside) {
            if (ratio === 0) {
                isNewSolution = false
                solution = savedSolution
                delta = 0
            } else {
                delta *= ratio
                solution = savedSolution + delta
                if (solution < bounds[0]) {
                    solution = bounds[0]
                    delta = solution - savedSolution
                } else if (solution > bounds[1]) {
                    solution = bounds[1]
                    delta = solution - savedSolution
                }
            }
        }
        return outside
    }

    /**
     * Updates the underlying function before capturing its state.
     * @returns {number} Value.
     */
    function finish() {
        fn.value(solution)
        return solution
    }

    if (!evaluate(solution)) {
        return null
    }
    let gradientStep = gradientSquared
    const history = [Math.max(objective, 1e-16)]
    const objectiveTolerance = numberEpsilon(objective)
    let changeDirection = false
    if (objective <= 1e-32 || gradientSquared <= 1e-64) {
        return solution
    }
    for (let iteration = 1; iteration <= 100; iteration += 1) {
        const previousMinimum = objective
        const previousGradientSquared = gradientSquared
        const previousSolution = solution
        savedSolution = solution

        // A scalar SVD keeps every nonzero singular value, including a Gauss pivot
        // below 1e-9. A zero singular value produces a zero Newton direction.
        let direction = derivative !== 0 ? -residual / derivative : 0
        const ratio = Math.abs(direction * inverseMaximumStep)
        if (ratio > 1) {
            direction /= ratio
        }
        let directionalDerivative = direction * gradient
        if (changeDirection || directionalDerivative >= -1e-32) {
            direction = -gradient
            directionalDerivative = -gradientSquared
        }
        if (Math.abs(directionalDerivative) <= 1e-32) {
            return finish()
        }
        let stepScale
        if (changeDirection) {
            stepScale = Math.min(gradientStep / Math.sqrt(Math.abs(directionalDerivative)), 1)
        } else {
            stepScale = 1
            gradientStep = 0.5 * stepScale / Math.abs(direction)
        }
        solution += stepScale * direction
        let outside = constrain()
        let savedGradient = gradient
        if (isNewSolution && !evaluate(solution)) {
            return null
        }
        if (objective <= 1e-32 || gradientSquared <= 1e-64) {
            return finish()
        }

        if (outside || objective / previousMinimum > 0.005) {
            directionalDerivative = gradient * direction
            let oldObjective = previousMinimum
            let stop = false
            let descentIterations = 0
            if (!outside) {
                while (objective / previousMinimum > 0.005 && !stop) {
                    if (objective < oldObjective && directionalDerivative < 0) {
                        descentIterations += 1
                        savedSolution = solution
                        oldObjective = objective
                        solution += stepScale * direction
                        stop = constrain()
                        stepScale *= 1.7
                    } else {
                        if (objective >= oldObjective || objective >= previousMinimum) {
                            let minimum = { good: false, delta }
                            if (descentIterations === 0) {
                                descentIterations += 1
                                minimum = ScalarMinimum.byDirection(
                                    savedSolution, delta, oldObjective, objective, savedGradient, gradient, tolerance, fn.value
                                )
                            } else if (changeDirection || descentIterations > 1 || oldObjective > previousMinimum) {
                                descentIterations += 1
                                minimum = ScalarMinimum.byThreePoints(
                                    previousSolution, savedSolution, solution, oldObjective, delta, tolerance, fn.value
                                )
                            }
                            delta = minimum.delta
                            if (!minimum.good) {
                                solution = savedSolution
                                objective = oldObjective
                            } else {
                                solution = savedSolution + delta
                                outside = constrain()
                            }
                            outside = false
                        }
                        stop = true
                    }
                    savedGradient = gradient
                    if (isNewSolution && !evaluate(solution)) {
                        return null
                    }
                    directionalDerivative = gradient * direction
                    if (Math.abs(directionalDerivative) <= 1e-32) {
                        if (objective > oldObjective) {
                            solution = savedSolution
                        }
                        return finish()
                    }
                    if (descentIterations >= 100) {
                        stop = true
                    }
                }
            }
            if (outside) {
                stop = objective > 1.001 * oldObjective
                // Search direction with its only variable constrained returns
                // direction=0, Dy=0; the boundary loop performs no new evaluation.
                if ((objective < oldObjective || descentIterations === 0) && !stop) {
                    savedSolution = solution
                    oldObjective = objective
                    direction = 0
                    directionalDerivative = 0
                }
                if ((objective / previousMinimum > 0.005 && objective >= oldObjective) || objective >= previousMinimum) {
                    const minimum = ScalarMinimum.byDirection(
                        savedSolution, delta, oldObjective, objective, savedGradient, gradient, tolerance, fn.value
                    )
                    delta = minimum.delta
                    if (!minimum.good) {
                        solution = savedSolution
                        outside = false
                    } else {
                        solution = savedSolution + delta
                        outside = constrain()
                        if (isNewSolution && !evaluate(solution)) {
                            return null
                        }
                    }
                    directionalDerivative = gradient * direction
                }
            }
        }

        history[iteration] = objective
        const verify = changeDirection || (iteration > 1
            ? history[iteration - 1] < 1e-4 * history[iteration - 2]
            : objective < 1e-6 * history[0])
        if (verify && Math.abs(previousSolution - solution) <= tolerance) {
            if (previousMinimum < objective) {
                solution = savedSolution
            }
            return finish()
        }
        if (objective - previousMinimum <= objectiveTolerance) {
            if (iteration > 5) {
                if (objective >= 0.95 * history[iteration - 5]) {
                    if (!changeDirection) {
                        changeDirection = true
                    } else {
                        // This stagnation return deliberately keeps the latest
                        // function evaluation state for the final solver callback.
                        return solution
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
            if (!changeDirection && !verify && Math.abs(previousSolution - solution) <= tolerance) {
                return finish()
            }
        } else if (!changeDirection) {
            changeDirection = true
            solution = previousSolution
            if (!evaluate(solution)) {
                return null
            }
        } else {
            return null
        }
    }
    return null
}

/**
 * Returns the spacing to the next larger representable number.
 * @param {number} value Input value to evaluate or validate.
 * @returns {number} Value.
 */
function numberEpsilon(value) {
    const storage = new DataView(new ArrayBuffer(8))
    storage.setFloat64(0, value)
    storage.setBigUint64(0, storage.getBigUint64(0) + 1n)
    return storage.getFloat64(0) - value
}
