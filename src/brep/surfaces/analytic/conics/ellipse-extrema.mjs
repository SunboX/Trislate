import { InverseTrigonometry } from '../numeric/inverse-trigonometry.mjs'
import { RealPower } from '../numeric/power.mjs'
import { Trigonometry } from '../numeric/trigonometry.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'

/** Finds the closest ellipse parameter using the real roots of its stationary equation. */
export class EllipseExtrema {
    static #ZERO_THRESHOLD = 1e-30
    static #MAX_NEWTON_ITERATIONS = 10
    static #OVERFLOW_LIMIT = 1e80

    /**
     * Finds the ellipse angle with minimum squared distance to the projected point.
     *
     * Substituting the tangent of the half angle into the stationarity condition gives
     * a quartic. Refine the real roots and apply bounded Newton iteration to the original
     * trigonometric equation. Rounding can affect which of two symmetric endpoints wins
     * a strict distance comparison when closing a seam.
     *
     * @param {object} ellipse Analytic ellipse descriptor.
     * @param {number[]} point Point projected onto the ellipse.
     * @returns {number} Closest parameter in the natural `0..2pi` interval.
     */
    static resolveEllipseClosestParameter(ellipse, point) {
        const delta = [point[0] - ellipse.origin[0], point[1] - ellipse.origin[1], point[2] - ellipse.origin[2]]
        const axialDistance = Vector3.dot(delta, ellipse.zAxis)
        // Project the point onto the ellipse plane before subtracting the center.
        // Reversing these operations changes rounding and can alter the selected seam endpoint.
        const projectedDelta = point.map((value, axis) => value + ellipse.zAxis[axis] * -axialDistance - ellipse.origin[axis])
        const localX = Vector3.dot(projectedDelta, ellipse.xAxis)
        const localY = Vector3.dot(projectedDelta, ellipse.yAxis)
        const majorRadius = Math.abs(Number(ellipse.majorRadius))
        const minorRadius = Math.abs(Number(ellipse.minorRadius))
        if (!(majorRadius > 1e-12) || !(minorRadius > 1e-12)) {
            return 0
        }

        const cosineSineCoefficient = (minorRadius * minorRadius - majorRadius * majorRadius) * 0.5
        let cosineCoefficient = -minorRadius * localY
        const sineCoefficient = majorRadius * localX
        if (Math.abs(cosineCoefficient) < 1e-16 * Math.max(Math.abs(cosineSineCoefficient), Math.abs(cosineCoefficient))) {
            cosineCoefficient = 0
        }

        const roots = EllipseExtrema.#solveTrigonometricEquationRoots(0, cosineSineCoefficient, cosineCoefficient, sineCoefficient, 0, 0, TWO_PI)
        let selectedParameter = 0
        let selectedDistance = Infinity
        for (const parameter of roots) {
            const cosine = Trigonometry.cos(parameter)
            const sine = Trigonometry.sin(parameter)
            const dx = majorRadius * cosine - localX
            const dy = minorRadius * sine - localY
            const distance = dx * dx + dy * dy
            if (distance < selectedDistance) {
                selectedDistance = distance
                selectedParameter = parameter
            }
        }
        return selectedParameter
    }

    /**
     * Solves the scaled quartic by Ferrari's method and refines the real roots.
     *
     * @param {number} a Fourth-degree coefficient.
     * @param {number} b Third-degree coefficient.
     * @param {number} c Second-degree coefficient.
     * @param {number} d First-degree coefficient.
     * @param {number} e Constant coefficient.
     * @returns {number[]} Real roots.
     * @internal
     */
    static solveQuarticRealRoots(a, b, c, d, e) {
        if (Math.abs(a) <= EllipseExtrema.#ZERO_THRESHOLD) {
            return EllipseExtrema.solveCubicRealRoots(b, c, d, e)
        }
        const normalizedA = b / a
        const normalizedB = c / a
        const normalizedC = d / a
        const normalizedD = e / a
        const scaleFactor = 2 ** Math.trunc(EllipseExtrema.#computeBaseExponent(normalizedD) / 4)
        const scaleSquared = scaleFactor * scaleFactor
        const scaledA = normalizedA / scaleFactor
        const scaledB = normalizedB / scaleSquared
        const scaledC = normalizedC / (scaleSquared * scaleFactor)
        const scaledD = normalizedD / (scaleSquared * scaleSquared)

        const resolventRoots = EllipseExtrema.solveCubicRealRoots(
            1,
            -scaledB,
            scaledA * scaledC - 4 * scaledD,
            scaledD * (4 * scaledB - scaledA * scaledA) - scaledC * scaledC
        )
        if (resolventRoots.length === 0) {
            return []
        }
        const resolvent = Math.max(...resolventRoots)
        const discriminant = scaledA * resolvent * 0.5 - scaledC
        let p0 = scaledA * scaledA * 0.25 - scaledB + resolvent
        p0 = p0 < 0 ? 0 : Math.sqrt(p0)
        let q0 = resolvent * resolvent * 0.25 - scaledD
        if (Math.abs(q0) < 10 * MACHINE_EPSILON) {
            q0 = 0
        } else {
            q0 = q0 < 0 ? 0 : Math.sqrt(q0)
        }
        const signedQ0 = Math.sign(discriminant || 1) * q0
        const epsilon = 100 * MACHINE_EPSILON
        const factors = [
            [scaledA * 0.5 + p0, resolvent * 0.5 + signedQ0],
            [scaledA * 0.5 - p0, resolvent * 0.5 - signedQ0]
        ].map(([linear, constant]) => [Math.abs(linear) <= epsilon ? 0 : linear, Math.abs(constant) <= epsilon ? 0 : constant])

        return factors
            .flatMap(([linear, constant]) => EllipseExtrema.#solveQuadraticRealRoots(1, linear, constant))
            .map((root) => EllipseExtrema.#refinePolynomialRoot(root * scaleFactor, [a, b, c, d, e]))
    }

    /**
     * Finds the real roots of a scaled cubic using Cardano's method.
     *
     * @param {number} a Third-degree coefficient.
     * @param {number} b Second-degree coefficient.
     * @param {number} c First-degree coefficient.
     * @param {number} d Constant coefficient.
     * @returns {number[]} Real roots.
     * @internal
     */
    static solveCubicRealRoots(a, b, c, d) {
        if (Math.abs(a) <= EllipseExtrema.#ZERO_THRESHOLD) {
            return EllipseExtrema.#solveQuadraticRealRoots(b, c, d)
        }
        const beta = b / a
        const gamma = c / a
        const delta = d / a
        const scaleFactor = 2 ** Math.trunc(EllipseExtrema.#computeBaseExponent(delta) / 3)
        const scaleSquared = scaleFactor * scaleFactor
        const scaledBeta = beta / scaleFactor
        const scaledGamma = gamma / scaleSquared
        const scaledDelta = delta / (scaleSquared * scaleFactor)
        const firstP = scaledGamma
        const secondP = -(scaledBeta * scaledBeta) / 3
        let p = firstP + secondP
        if (Math.abs(p) <= 5 * MACHINE_EPSILON * (Math.abs(firstP) + Math.abs(secondP))) {
            p = 0
        }
        const firstQ = scaledDelta
        const secondQ = (-scaledBeta * scaledGamma) / 3
        const thirdQ = (2 * scaledBeta * scaledBeta * scaledBeta) / 27
        let q = firstQ + secondQ + thirdQ
        if (Math.abs(q) <= 10 * MACHINE_EPSILON * (Math.abs(firstQ) + Math.abs(secondQ) + Math.abs(thirdQ))) {
            q = 0
        }
        if (Math.abs(p) > EllipseExtrema.#OVERFLOW_LIMIT) {
            return []
        }

        const pCube = (p * p * p) / 27
        let discriminant = pCube + (q * q) / 4
        if (p < 0) {
            discriminant = EllipseExtrema.#computeSpecialCubicDiscriminant(scaledBeta, scaledGamma, scaledDelta, pCube)
        }
        let roots
        if (discriminant < 0) {
            roots = EllipseExtrema.#solveCubicThreeRealRoots(scaledBeta, scaledGamma, scaledDelta, p, q, discriminant)
        } else if (discriminant > 0) {
            roots = [EllipseExtrema.#solveCubicOneRealRoot(scaledBeta, scaledDelta, p, q, discriminant)]
        } else {
            roots = EllipseExtrema.#solveCubicMultipleRoots(scaledBeta, scaledGamma, scaledDelta, p, q)
        }
        return roots.map((root) => EllipseExtrema.#refinePolynomialRoot(root * scaleFactor, [a, b, c, d]))
    }

    /**
     * Solves a quadratic equation in sine and cosine over a finite angular interval.
     *
     * @param {number} a Cosine-squared coefficient.
     * @param {number} b Cosine-sine coefficient before the factor of two.
     * @param {number} c Cosine coefficient.
     * @param {number} d Sine coefficient.
     * @param {number} e Constant coefficient.
     * @param {number} lowerBound Inclusive lower parameter bound.
     * @param {number} upperBound Inclusive upper parameter bound.
     * @returns {number[]} Sorted real solutions.
     * @private
     */
    static #solveTrigonometricEquationRoots(a, b, c, d, e, lowerBound, upperBound) {
        const epsilon = 1.5e-12
        const analyticRoots = EllipseExtrema.#resolveAnalyticTrigonometricRoots(a, b, c, d, e, epsilon)
        if (analyticRoots) {
            // Preserve the closed-form angles on the ellipse axes. A Newton step can shift
            // these parameters even when the input point lies exactly on the ellipse.
            return analyticRoots
                .map((parameter) => (parameter <= lowerBound - epsilon ? parameter + TWO_PI : parameter))
                .filter((parameter) => parameter >= lowerBound - 1e-9 && parameter <= upperBound + 1e-9)
                .map((parameter) => Math.max(lowerBound, Math.min(upperBound, parameter)))
        }
        const quarticCoefficients = [a - c + e, 2 * d - 4 * b, 2 * e - 2 * a, 4 * b + 2 * d, a + c + e]
        const halfAngleRoots = EllipseExtrema.solveQuarticRealRoots(...quarticCoefficients).sort((left, right) => left - right)
        const intervalLength = Math.min(upperBound - lowerBound, TWO_PI)
        const intervalNewtonLimit = (upperBound - lowerBound) * 0.01
        const solutions = []
        for (const halfAngleRoot of halfAngleRoots) {
            let parameter = Trigonometry.atan(halfAngleRoot) * 2
            if (halfAngleRoot <= -epsilon) {
                parameter = TWO_PI - Math.abs(parameter)
            }
            if (parameter < lowerBound) {
                parameter += TWO_PI
            }
            const relative = parameter - lowerBound
            if (relative < -EllipseExtrema.#numberEpsilon(intervalLength) || relative > intervalLength + EllipseExtrema.#numberEpsilon(intervalLength)) {
                continue
            }

            const refined = EllipseExtrema.#refineTrigonometricRoot(a, b, c, d, e, parameter)
            if (Math.abs(refined - parameter) <= intervalNewtonLimit) {
                parameter = refined
            }
            EllipseExtrema.#insertSorted(solutions, parameter)
        }

        if (solutions.length < 4 && Math.abs(a - c + e) <= epsilon) {
            const piParameter = Math.PI
            if (piParameter >= lowerBound - EllipseExtrema.#numberEpsilon(intervalLength) && piParameter <= upperBound + EllipseExtrema.#numberEpsilon(intervalLength)) {
                if (!solutions.some((parameter) => Math.abs(parameter - piParameter) <= epsilon)) {
                    EllipseExtrema.#insertSorted(solutions, piParameter)
                }
            }
        }
        return solutions
    }

    /**
     * Solves reduced equations directly when sine or cosine terms vanish.
     * The caller treats coefficients below 1.5e-12 as zero and allows a 1e-9 radian
     * margin when clipping the resulting angles to the requested interval.
     * @param {number} a Squared-cosine coefficient.
     * @param {number} b Half the mixed sine/cosine coefficient.
     * @param {number} c Cosine coefficient.
     * @param {number} d Sine coefficient.
     * @param {number} e Constant term.
     * @param {number} epsilon Absolute coefficient threshold for reducing the equation.
     * @returns {number[]|null} Analytical roots, or null for the quartic path.
     * @private
     */
    static #resolveAnalyticTrigonometricRoots(a, b, c, d, e, epsilon) {
        if (Math.abs(a) > epsilon || Math.abs(e) > epsilon) {
            return null
        }
        if (Math.abs(b) <= epsilon) {
            if (Math.abs(c) <= epsilon) {
                return Math.abs(d) <= epsilon ? [] : [0, Math.PI]
            }
            if (Math.abs(d) <= epsilon) {
                return [Math.PI / 2, (3 * Math.PI) / 2]
            }
            return null
        }
        if (Math.abs(c) <= epsilon) {
            const roots = [0, Math.PI]
            const ratio = -d / (2 * b)
            if (Math.abs(ratio) <= 1 + 1e-9) {
                const angle = ratio >= 1 ? 0 : ratio <= -1 ? Math.PI : InverseTrigonometry.acos(ratio)
                roots.push(angle, ratio >= 1 || ratio <= -1 ? angle : TWO_PI - angle)
            }
            return roots
        }
        if (Math.abs(d) <= epsilon) {
            const roots = [Math.PI / 2, (3 * Math.PI) / 2]
            const ratio = -c / (2 * b)
            if (Math.abs(ratio) <= 1 + 1e-9) {
                const angle = ratio >= 1 ? Math.PI / 2 : ratio <= -1 ? (3 * Math.PI) / 2 : InverseTrigonometry.asin(ratio)
                roots.push(angle, ratio >= 1 || ratio <= -1 ? angle : Math.PI - angle)
            }
            return roots
        }
        return null
    }

    /**
     * Refines a trigonometric root by Newton iteration, keeping the angle with the smallest absolute residual.
     *
     * @param {number} a Cosine-squared coefficient.
     * @param {number} b Cosine-sine coefficient before the factor of two.
     * @param {number} c Cosine coefficient.
     * @param {number} d Sine coefficient.
     * @param {number} e Constant coefficient.
     * @param {number} guess Initial parameter.
     * @returns {number} Best visited parameter.
     * @private
     */
    static #refineTrigonometricRoot(a, b, c, d, e, guess) {
        let parameter = guess
        let delta = Number.MAX_VALUE
        let value = Number.MAX_VALUE
        let bestParameter = parameter
        let bestValue = Number.MAX_VALUE
        let iteration = 1
        while (iteration <= EllipseExtrema.#MAX_NEWTON_ITERATIONS && (Math.abs(delta) > 1e-15 || Math.abs(value) > 1.5e-12)) {
            const cosine = Trigonometry.cos(parameter)
            const sine = Trigonometry.sin(parameter)
            // Keep the product grouping stable when evaluating the residual and derivative together.
            // Small rounding changes can select a different iterate as the best root.
            const aCosine = a * cosine
            const bSine = b * sine
            value = aCosine * cosine + bSine * (cosine + cosine) + c * cosine + d * sine + e
            let derivative = -aCosine * sine + b * (cosine * cosine - sine * sine)
            derivative += derivative
            derivative += -c * sine + d * cosine
            if (Math.abs(value) < bestValue) {
                bestValue = Math.abs(value)
                bestParameter = parameter
            }
            if (derivative === 0) {
                iteration = EllipseExtrema.#MAX_NEWTON_ITERATIONS + 1
                break
            }
            delta = value / derivative
            parameter -= delta
            iteration += 1
        }
        // Return the polynomial estimate if the derivative vanishes or the iteration limit is reached.
        return iteration <= EllipseExtrema.#MAX_NEWTON_ITERATIONS ? bestParameter : guess
    }

    /**
     * Reduces cancellation in the cubic discriminant when the depressed linear coefficient is negative.
     *
     * @param {number} beta Normalized cubic second-degree coefficient.
     * @param {number} gamma Normalized cubic first-degree coefficient.
     * @param {number} delta Normalized cubic constant coefficient.
     * @param {number} pCube Cubed depressed coefficient divided by 27.
     * @returns {number} Stabilized discriminant.
     * @private
     */
    static #computeSpecialCubicDiscriminant(beta, gamma, delta, pCube) {
        const sigma = (beta * gamma) / 3 - (2 * beta * beta * beta) / 27
        const psi = (gamma * gamma * (4 * gamma - beta * beta)) / 27
        const first = sigma >= 0 ? sigma + 2 * Math.sqrt(-pCube) : sigma - 2 * Math.sqrt(-pCube)
        const second = psi / first
        if (
            Math.abs(delta - first) >= 18 * MACHINE_EPSILON * (Math.abs(delta) + Math.abs(first)) &&
            Math.abs(delta - second) >= 24 * MACHINE_EPSILON * (Math.abs(delta) + Math.abs(second))
        ) {
            return ((delta - first) * (delta - second)) / 4
        }
        return 0
    }

    /**
     * Resolves three distinct real cubic roots.
     *
     * @param {number} beta Normalized second-degree coefficient.
     * @param {number} gamma Normalized first-degree coefficient.
     * @param {number} delta Normalized constant coefficient.
     * @param {number} p Depressed cubic first-degree coefficient.
     * @param {number} q Depressed cubic constant coefficient.
     * @param {number} discriminant Negative discriminant.
     * @returns {number[]} Three real roots.
     * @private
     */
    static #solveCubicThreeRealRoots(beta, gamma, delta, p, q, discriminant) {
        if (beta === 0 && q === 0) {
            const root = Math.sqrt(-p)
            return [root, -root, 0]
        }
        const betaSign = beta >= 0 ? 1 : -1
        const omega = Trigonometry.atan((0.5 * q) / Math.sqrt(-discriminant))
        const pScale = Math.sqrt(-p / 3)
        const firstOffset = -2 * betaSign * pScale * Trigonometry.cos(Math.PI / 6 - (betaSign * omega) / 3)
        const first = -beta / 3 + firstOffset
        let second
        if (beta * q <= 0) {
            second = -beta / 3 + 2 * pScale * Trigonometry.sin(omega / 3)
        } else {
            const deltaBetaGamma = delta - beta * gamma
            const deltaSign = deltaBetaGamma >= 0 ? 1 : -1
            const firstDenominator = (8 * beta * beta) / 9 - (4 * beta * firstOffset) / 3 - (2 * q) / firstOffset
            const secondDenominator = 2 * firstOffset * firstOffset - q / firstOffset
            second = deltaBetaGamma / firstDenominator + (deltaSign * Math.sqrt(-27 * discriminant)) / secondDenominator
        }
        return [first, second, -delta / (first * second)]
    }

    /**
     * Resolves one real cubic root for a positive discriminant.
     *
     * @param {number} beta Normalized second-degree coefficient.
     * @param {number} delta Normalized constant coefficient.
     * @param {number} p Depressed cubic first-degree coefficient.
     * @param {number} q Depressed cubic constant coefficient.
     * @param {number} discriminant Positive discriminant.
     * @returns {number} Real root.
     * @private
     */
    static #solveCubicOneRealRoot(beta, delta, p, q, discriminant) {
        let u = Math.sqrt(discriminant) + Math.abs(q / 2)
        u = u >= 0 ? RealPower.evaluate(u, 1 / 3) : -RealPower.evaluate(Math.abs(u), 1 / 3)
        const h = p >= 0 ? u * u + p / 3 + ((p / u) * (p / u)) / 9 : (u * Math.abs(q)) / (u * u - p / 3)
        if (beta * q >= 0) {
            if (Math.abs(h) <= Number.MIN_VALUE && Math.abs(q) <= Number.MIN_VALUE) {
                return -beta / 3 - u + p / (3 * u)
            }
            return -beta / 3 - q / h
        }
        return -delta / ((beta * beta) / 9 + h - (beta * q) / (3 * h))
    }

    /**
     * Resolves repeated real cubic roots for a zero discriminant.
     *
     * @param {number} beta Normalized second-degree coefficient.
     * @param {number} gamma Normalized first-degree coefficient.
     * @param {number} delta Normalized constant coefficient.
     * @param {number} p Depressed cubic first-degree coefficient.
     * @param {number} q Depressed cubic constant coefficient.
     * @returns {number[]} Three roots including multiplicity.
     * @private
     */
    static #solveCubicMultipleRoots(beta, gamma, delta, p, q) {
        const qSign = q >= 0 ? 1 : -1
        const pScale = Math.sqrt(-p / 3)
        if (beta * q <= 0) {
            const repeated = -beta / 3 + qSign * pScale
            const third = beta * q === 0 ? -beta / 3 - 2 * qSign * pScale : -delta / (repeated * repeated)
            return [repeated, repeated, third]
        }
        const repeated = -gamma / (beta + 3 * qSign * pScale)
        return [repeated, repeated, -beta / 3 - 2 * qSign * pScale]
    }

    /**
     * Solves a quadratic using a root formula that avoids subtracting nearly equal numbers.
     *
     * @param {number} a Second-degree coefficient.
     * @param {number} b First-degree coefficient.
     * @param {number} c Constant coefficient.
     * @returns {number[]} Real roots including multiplicity.
     * @private
     */
    static #solveQuadraticRealRoots(a, b, c) {
        if (Math.abs(a) <= EllipseExtrema.#ZERO_THRESHOLD) {
            return Math.abs(b) <= EllipseExtrema.#ZERO_THRESHOLD ? [] : [-c / b]
        }
        const p = b / a
        const q = c / a
        const discriminantEpsilon = 3 * MACHINE_EPSILON * (p * p + Math.abs(4 * q))
        let discriminant = p * p - 4 * q
        if (Math.abs(discriminant) <= discriminantEpsilon) {
            discriminant = 0
        }
        if (discriminant < 0) {
            return []
        }
        if (discriminant === 0) {
            const root = EllipseExtrema.#refinePolynomialRoot(-0.5 * p, [1, p, q])
            return [root, root]
        }
        let first = p > 0 ? -(p + Math.sqrt(discriminant)) / 2 : -(p - Math.sqrt(discriminant)) / 2
        first = EllipseExtrema.#refinePolynomialRoot(first, [1, p, q])
        const second = EllipseExtrema.#refinePolynomialRoot(q / first, [1, p, q])
        return [first, second]
    }

    /**
     * Refines a polynomial root with Newton steps using Horner's method for the residual and slope.
     *
     * @param {number} initialRoot Initial root.
     * @param {number[]} coefficients Descending polynomial coefficients.
     * @returns {number} Refined root when its residual improves.
     * @private
     */
    static #refinePolynomialRoot(initialRoot, coefficients) {
        let root = initialRoot
        const initialValue = EllipseExtrema.#evaluatePolynomial(coefficients, initialRoot)
        let value = 0
        for (let iteration = 1; iteration < EllipseExtrema.#MAX_NEWTON_ITERATIONS; iteration += 1) {
            const evaluation = EllipseExtrema.#evaluatePolynomialWithDerivative(coefficients, root)
            value = evaluation.value
            if (Math.abs(evaluation.derivative) <= EllipseExtrema.#ZERO_THRESHOLD) {
                break
            }
            const delta = -value / evaluation.derivative
            if (Math.abs(delta) <= MACHINE_EPSILON * Math.abs(root)) {
                break
            }
            root += delta
        }
        return Math.abs(value) <= Math.abs(initialValue) ? root : initialRoot
    }

    /**
     * Evaluates a polynomial and its derivative together using Horner's method.
     *
     * @param {number[]} coefficients Descending polynomial coefficients.
     * @param {number} x Evaluation coordinate.
     * @returns {{value: number, derivative: number}} Value and derivative.
     * @private
     */
    static #evaluatePolynomialWithDerivative(coefficients, x) {
        let value = coefficients[0] * x + coefficients[1]
        let derivative = coefficients[0]
        for (let index = 2; index < coefficients.length; index += 1) {
            derivative = derivative * x + value
            value = value * x + coefficients[index]
        }
        return { value, derivative }
    }

    /**
     * Evaluates a polynomial through Horner's method.
     *
     * @param {number[]} coefficients Descending polynomial coefficients.
     * @param {number} x Evaluation coordinate.
     * @returns {number} Polynomial value.
     * @private
     */
    static #evaluatePolynomial(coefficients, x) {
        return coefficients.slice(1).reduce((value, coefficient) => value * x + coefficient, coefficients[0])
    }

    /**
     * Computes the signed base-two exponent used for coefficient scaling.
     *
     * @param {number} value Coefficient value.
     * @returns {number} Signed truncated exponent.
     * @private
     */
    static #computeBaseExponent(value) {
        if (value > 1) {
            return Math.trunc(Math.log(value) / Math.log(2))
        }
        if (value < -1) {
            return Math.trunc(-Math.log(-value) / Math.log(2))
        }
        return 0
    }

    /**
     * Scales machine epsilon by the magnitude of the parameter interval.
     *
     * @param {number} value Reference magnitude.
     * @returns {number} Floating-point comparison tolerance.
     * @private
     */
    static #numberEpsilon(value) {
        return Math.abs(value) * MACHINE_EPSILON
    }

    /**
     * Inserts a scalar into a sorted array.
     *
     * @param {number[]} values Sorted values.
     * @param {number} value Value to insert.
     * @returns {void}
     * @private
     */
    static #insertSorted(values, value) {
        let index = 0
        while (index < values.length && values[index] <= value) {
            index += 1
        }
        values.splice(index, 0, value)
    }
}

const MACHINE_EPSILON = Number.EPSILON
const TWO_PI = Math.PI * 2
