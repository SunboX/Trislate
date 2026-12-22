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
