/** Finds a scalar minimum using direction search, bracketing, and Brent iteration. */
export class ScalarMinimum {
    /**
     * Interpolates between two points along the search direction and falls back to Brent minimization.
     *
     * @param {number} point Initial parameter.
     * @param {number} direction Proposed step.
     * @param {number} initial Initial half-squared residual.
     * @param {number} proposed Proposed half-squared residual.
     * @param {number} gradient Initial objective gradient.
     * @param {number} nextGradient Proposed objective gradient.
     * @param {number} tolerance Parameter tolerance.
     * @param {function} value Scalar or residual-vector evaluator for one variable.
     * @param {number} [gradientNormSquared=gradient*gradient] Full objective-gradient norm for a constrained direction.
     * @returns {{good: boolean, delta: number}} Accepted direction and status.
     */
    static byDirection(
        point,
        direction,
        initial,
        proposed,
        gradient,
        nextGradient,
        tolerance,
        value,
        gradientNormSquared = gradient * gradient
    ) {
        if (Math.abs(initial) >= 1e100 || Math.abs(proposed) >= 1e100) {
            return { good: false, delta: direction }
        }
        const tolerance1d = Math.abs(direction) > 1e-20 ? Math.min(1.1, tolerance / Math.abs(direction)) : 1.1
        if (tolerance1d > 0.9) {
            return { good: false, delta: direction }
        }
        const firstDerivative = gradient * direction
        const lastDerivative = nextGradient * direction
        let location
        if (firstDerivative < -1e-20 && lastDerivative > 1e-20) {
            location = -firstDerivative / (lastDerivative - firstDerivative)
        } else {
            const quadratic = proposed - (firstDerivative + initial)
            if (Math.abs(quadratic) <= 1e-20) {
                location = Math.abs(firstDerivative) >= 1e-20 ? -initial / firstDerivative : 0
            } else {
                const discriminant = firstDerivative * firstDerivative - 4 * quadratic * initial
                if (discriminant > 1e-9) {
                    const root = Math.sqrt(discriminant)
                    location = -(firstDerivative + root)
                    const alternative = root - firstDerivative
                    if (Math.abs(alternative) < Math.abs(location)) {
                        location = alternative
                    }
                    location /= 2 * quadratic
                } else {
                    location = -(0.5 * firstDerivative) / quadratic
                }
            }
        }
        if (Math.abs(location) >= 1) {
            return { good: false, delta: direction }
        }
        /**
         * Evaluates the line objective with multiplication before addition.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number|null} Value, or null when unavailable.
         */
        function objective(parameter) {
            return ScalarMinimum.#evaluateScalarObjective(value, direction * parameter + point)
        }
        const interpolated = objective(location)
        let good = interpolated !== null && interpolated < initial
        let result = good ? interpolated : initial
        if (interpolated > 0.2 * initial && tolerance1d < 0.5) {
            const first = location < 0 ? location : 0
            const middle = location < 0 ? 0 : location
            let minimum = ScalarMinimum.byBrent(objective, first, middle, 1, tolerance1d)
            if (minimum && minimum.value <= result) {
                location = minimum.parameter
                result = minimum.value
                good = true
                if (gradientNormSquared > 1e14 && location > first && location < 1) {
                    minimum = ScalarMinimum.byBrent(objective, first, (first + location) / 2, location, tolerance1d)
                    if (minimum && minimum.value <= result) {
                        location = minimum.parameter
                        result = minimum.value
                    }
                    minimum = ScalarMinimum.byBrent(objective, location, (1 + location) / 2, 1, tolerance1d)
                    if (minimum && minimum.value <= result) {
                        location = minimum.parameter
                    }
                }
            }
        }
        return { good, delta: good ? direction * location : direction }
    }

    /**
     * Applies three-point direction minimization after several useful descent steps.
     * @param {number} first First scalar in the calculation.
     * @param {number} middle Middle used by the operation.
     * @param {number} last Last scalar in the calculation.
     * @param {unknown} initial Initial used by the operation.
     * @param {number} delta Delta used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {unknown} value Input value to evaluate or validate.
     * @returns {{ good: boolean, delta: unknown }} Value.
     */
    static byThreePoints(first, middle, last, initial, delta, tolerance, value) {
        let tolerance1d = Math.abs(delta) > 1e-16 ? Math.min(2.1, tolerance / Math.abs(delta)) : 2.1
        if (tolerance1d > 1.9) {
            return { good: false, delta }
        }
        tolerance1d /= 3
        delta = middle - first
        const length = Math.abs(delta)
        if (length <= 1e-16) {
            return { good: false, delta }
        }
        const inverseLength = 1 / length
        const upper = Math.abs(last - middle) * inverseLength
        if (upper < 1e-2) {
            return { good: false, delta }
        }
        const minimum = ScalarMinimum.byBrent(
            (parameter) => ScalarMinimum.#evaluateScalarObjective(value, delta * parameter + middle), -1, 0, upper, tolerance1d
        )
        const good = minimum !== null && minimum.value < initial
        return { good, delta: good ? delta * minimum.parameter : delta }
    }

    /**
     * Runs Brent minimization with its stopping test, golden constant and update order.
     * @param {(parameter: unknown) => number|null} value Input value to evaluate or validate.
     * @param {number} first First scalar in the calculation.
     * @param {number} middle Middle used by the operation.
     * @param {number} last Last scalar in the calculation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {{ parameter: unknown, value: unknown }|null} Value, or null when unavailable.
     */
    static byBrent(value, first, middle, last, tolerance) {
        let lower = Math.min(first, last)
        let upper = Math.max(first, last)
        let x = middle
        let w = middle
        let v = middle
        let fx = value(x)
        if (fx === null) {
            return null
        }
        let fw = fx
        let fv = fx
        let previousStep = 0
        let step = Number.MAX_VALUE
        for (let iteration = 0; iteration < 100; iteration += 1) {
            const center = 0.5 * (lower + upper)
            const tolerance1 = tolerance * Math.abs(x) + tolerance
            const tolerance2 = 2 * tolerance1
            if (x <= tolerance2 + lower && x >= upper - tolerance2) {
                return { parameter: x, value: fx }
            }
            if (Math.abs(previousStep) > tolerance1) {
                const r = (x - w) * (fx - fv)
                let q = (x - v) * (fx - fw)
                let p = (x - v) * q - (x - w) * r
                q = 2 * (q - r)
                if (q > 0) {
                    p = -p
                }
                q = Math.abs(q)
                const savedStep = previousStep
                previousStep = step
                if (Math.abs(p) >= Math.abs(0.5 * q * savedStep) || p <= q * (lower - x) || p >= q * (upper - x)) {
                    previousStep = x >= center ? lower - x : upper - x
                    step = 0.381966 * previousStep
                } else {
                    step = p / q
                    const candidate = x + step
                    if (candidate - lower < tolerance2 || upper - candidate < tolerance2) {
                        step = ScalarMinimum.#copySign(tolerance1, center - x)
                    }
                }
            } else {
                previousStep = x >= center ? lower - x : upper - x
                step = 0.381966 * previousStep
            }
            const candidate = Math.abs(step) >= tolerance1 ? x + step : x + ScalarMinimum.#copySign(tolerance1, step)
            const sample = value(candidate)
            if (sample === null) {
                return null
            }
            if (sample <= fx) {
                if (candidate >= x) {
                    lower = x
                } else {
                    upper = x
                }
                v = w
                w = x
                x = candidate
                fv = fw
                fw = fx
                fx = sample
            } else {
                if (candidate < x) {
                    lower = candidate
                } else {
                    upper = candidate
                }
                if (sample <= fw || w === x) {
                    v = w
                    w = candidate
                    fv = fw
                    fw = sample
                } else if (sample <= fv || v === x || v === w) {
                    v = candidate
                    fv = sample
                }
            }
        }
        return null
    }

    /**
     * Computes half the squared residual along the line, rejecting infinities.
     * @param {Function} value Input value to evaluate or validate.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number|null} Scalar objective, or null when unavailable.
     */
    static #evaluateScalarObjective(value, parameter) {
        const residual = value(parameter)
        if (Array.isArray(residual)) {
            let normSquared = 0
            for (const component of residual) {
                if (Math.abs(component) >= 1e100) {
                    return null
                }
                normSquared += component * component
            }
            return 0.5 * normSquared
        }
        return residual === null || Math.abs(residual) >= 1e100 ? null : 0.5 * (residual * residual)
    }

    /**
     * Copies the sign bit, including the sign of negative zero.
     * @param {unknown} value Input value to evaluate or validate.
     * @param {number} sign Sign used by the operation.
     * @returns {number} Sign.
     */
    static #copySign(value, sign) {
        return sign < 0 || Object.is(sign, -0) ? -Math.abs(value) : Math.abs(value)
    }
}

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

/**
 * Refines a bracketed root with Brent iteration followed by Newton corrections.
 * @param {(parameter: number) => ({residual: number, derivative: number}|null)} evaluate Scalar value and derivative.
 * @param {number} firstParameter Lower bracket parameter.
 * @param {number} firstResidual Lower bracket value.
 * @param {number} secondParameter Upper bracket parameter.
 * @param {number} secondResidual Upper bracket value.
 * @param {number} tolerance Parameter tolerance.
 * @returns {number} Retained root parameter.
 */
export function solveBracketedFunctionRoot(evaluate, firstParameter, firstResidual, secondParameter, secondResidual, tolerance) {
    let previousParameter = firstParameter
    let parameter = secondParameter
    let bracketParameter = secondParameter
    let previousResidual = firstResidual
    let residual = secondResidual
    let bracketResidual = secondResidual
    let previousStep = 0
    let step = 0
    const halfTolerance = 0.5 * tolerance

    for (let iteration = 0; iteration < 100; iteration += 1) {
        if ((residual > 0 && bracketResidual > 0) || (residual < 0 && bracketResidual < 0)) {
            bracketParameter = previousParameter
            bracketResidual = previousResidual
            previousStep = parameter - previousParameter
            step = previousStep
        }
        if (Math.abs(bracketResidual) < Math.abs(residual)) {
            previousParameter = parameter
            parameter = bracketParameter
            bracketParameter = previousParameter
            previousResidual = residual
            residual = bracketResidual
            bracketResidual = previousResidual
        }

        const currentTolerance = 2e-14 * Math.abs(parameter) + halfTolerance
        const midpoint = 0.5 * (bracketParameter - parameter)
        if (Math.abs(midpoint) < currentTolerance || residual === 0) {
            const preNewtonParameter = parameter
            const newtonTrace = []
            let newtonParameter = parameter
            for (let newtonIteration = 0; newtonIteration < 6; newtonIteration += 1) {
                const state = evaluate(newtonParameter)
                if (!state) {
                    break
                }
                newtonTrace.push({ parameter: newtonParameter, residual: state.residual, derivative: state.derivative })
                let candidateParameter = newtonParameter
                if (Math.abs(state.derivative) > 1e-10) {
                    candidateParameter -= state.residual / state.derivative
                }
                if (candidateParameter < firstParameter || candidateParameter > secondParameter) {
                    break
                }
                const candidateState = evaluate(candidateParameter)
                if (!candidateState || !(Math.abs(candidateState.residual) < Math.abs(residual))) {
                    break
                }
                parameter = candidateParameter
                residual = candidateState.residual
                newtonParameter = candidateParameter
            }
            if (typeof process !== 'undefined' && process?.env?.DEBUG_ISO_CURVE_ROOT === '1') {
                console.log(
                    'CURVE_ROOT_ITERATION',
                    JSON.stringify({
                        firstParameter,
                        firstResidual,
                        secondParameter,
                        secondResidual,
                        tolerance,
                        preNewtonParameter,
                        root: parameter,
                        newtonTrace
                    })
                )
            }
            return parameter
        }

        if (Math.abs(previousStep) >= currentTolerance && Math.abs(previousResidual) > Math.abs(residual)) {
            const ratio = residual / previousResidual
            let numerator
            let denominator
            if (previousParameter === bracketParameter) {
                numerator = 2 * midpoint * ratio
                denominator = 1 - ratio
            } else {
                const previousBracketRatio = previousResidual / bracketResidual
                const currentBracketRatio = residual / bracketResidual
                numerator =
                    ratio *
                    (2 * midpoint * previousBracketRatio * (previousBracketRatio - currentBracketRatio) -
                        (parameter - previousParameter) * (currentBracketRatio - 1))
                denominator = (previousBracketRatio - 1) * (currentBracketRatio - 1) * (ratio - 1)
            }
            if (numerator > 0) {
                denominator = -denominator
            }
            numerator = Math.abs(numerator)
            const firstLimit = 3 * midpoint * denominator - Math.abs(currentTolerance * denominator)
            const secondLimit = Math.abs(previousStep * denominator)
            if (2 * numerator < Math.min(firstLimit, secondLimit)) {
                previousStep = step
                step = numerator / denominator
            } else {
                step = midpoint
                previousStep = step
            }
        } else {
            step = midpoint
            previousStep = step
        }

        previousParameter = parameter
        previousResidual = residual
        parameter += Math.abs(step) > currentTolerance ? step : midpoint >= 0 ? Math.abs(currentTolerance) : -Math.abs(currentTolerance)
        residual = evaluate(parameter)?.residual ?? Infinity
    }

    return parameter
}
