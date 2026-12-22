import { C1CurveApproximation } from '../../pcurves/c1-curve-approximation.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { PcurveBandMatrix } from '../../bspline/projected-pcurves/interpolation-band-matrix.mjs'

/** Builds and evaluates rational circular arc approximations. */
export class CircularArcApproximation {
    static #CIRCULAR_APPROXIMATION_CACHE_LIMIT = 128
    static #circularApproximationCache = []

    /**
     * Converts a circular arc to the exact quasi-angular parameterization rational B-spline.
     *
     * The interpolator evaluates one cubic half-angle polynomial pair at Schoenberg parameters, squares
     * those values into homogeneous degree-six circle samples, and solves the B-spline
     * interpolation system. The returned control points are on the unit circle's local XY plane; callers can
     * apply any circle radius and placement without changing the weights or parameterization.
     *
     * @param {number} firstParameter First circular angle.
     * @param {number} lastParameter Last circular angle.
     * @returns {{degree: number, knots: number[], multiplicities: number[], controlPoints: number[][], weights: number[]}} Rational B-spline descriptor.
     */
    static buildQuasiAngularCircularArcBspline(firstParameter, lastParameter) {
        const sweep = lastParameter - firstParameter
        if (!Number.isFinite(sweep) || sweep <= 0 || sweep > Math.PI * 2 + 1e-12) {
            throw new RangeError('Quasi-angular circular conversion requires a positive sweep no greater than one period')
        }

        const alpha = sweep * 0.5
        const beta = (lastParameter + firstParameter) * 0.5
        const gamma = alpha * 0.5
        let quadraticCoefficient = -1 / (gamma * gamma)
        if (gamma < Math.PI * 0.5) {
            quadraticCoefficient = gamma < 1e-7 ? -6 / 15 : quadraticCoefficient + gamma / (3 * (Trigonometry.tan(gamma) - gamma))
        }
        const cubicCoefficient = 1 / 3 + quadraticCoefficient
        // Rational sine and cosine construction interpolates homogeneous
        // samples at B-spline curve evaluation's Schoenberg stations. Symbolic power-to-Bezier conversion
        // is algebraically equivalent but loses the coefficient rounding history.
        const degree = 6
        const knots = Array(degree + 1)
            .fill(-alpha)
            .concat(Array(degree + 1).fill(alpha))
        const parameters = Array.from({ length: degree + 1 }, (unused, index) => {
            let sum = 0
            for (let offset = 1; offset <= degree; offset += 1) {
                sum += knots[index + offset]
            }
            return sum * (1 / degree)
        })
        const homogeneous = parameters.map((parameter) => {
            const halfParameter = parameter * 0.5
            // Polynomial value evaluation performs every multiply/add, including
            // zero coefficients, when evaluating V=t+q*t^3 and U=1+p*t^2.
            let numerator = cubicCoefficient
            numerator = numerator * halfParameter + 0
            numerator = numerator * halfParameter + 1
            numerator = numerator * halfParameter + 0
            let denominator = 0
            denominator = denominator * halfParameter + quadraticCoefficient
            denominator = denominator * halfParameter + 0
            denominator = denominator * halfParameter + 1
            return [
                denominator * denominator - numerator * numerator,
                2 * denominator * numerator,
                denominator * denominator + numerator * numerator
            ]
        })
        const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(
            degree + 1,
            degree,
            knots,
            parameters,
            Array(degree + 1).fill(0),
            degree,
            degree
        )
        if (!matrix.length || !PcurveBandMatrix.factorBandMatrix(matrix, degree, degree)) {
            throw new RangeError('Quasi-angular homogeneous interpolation failed')
        }
        const coordinates = [0, 1, 2].map((axis) =>
            PcurveBandMatrix.solveBandSystem(
                matrix,
                degree,
                degree,
                homogeneous.map((point) => point[axis])
            )
        )
        const weights = coordinates[2]
        const cosine = Trigonometry.cos(beta)
        const sine = Trigonometry.sin(beta)
        const controlPoints = weights.map((weight, index) => {
            const inverse = 1 / weight
            const x = coordinates[0][index] * inverse
            const y = coordinates[1][index] * inverse
            return [cosine * x - sine * y, sine * x + cosine * y]
        })

        return {
            degree: 6,
            knots: [firstParameter, lastParameter],
            multiplicities: [7, 7],
            controlPoints,
            weights
        }
    }

    /**
     * Approximates a placed-radius circular arc with the C1 Jacobi projection.
     *
     * This planar wrapper retains unit-circle poles for existing surface adaptors. Callers
     * that need placement-identical coefficients can pass their 3D evaluator to approximateC1Curve.
     * Degree selection uses polynomial evaluation's analytic Jacobi residual bound in physical length units.
     *
     * @param {number} firstParameter First angular parameter.
     * @param {number} lastParameter Last angular parameter.
     * @param {number} radius Physical circle radius for the absolute error bound.
     * @param {number} [tolerance=1e-5] Absolute approximation tolerance.
     * @returns {{degree: number, controlPoints: number[][], maximumError: number}} Unit-circle Bezier approximation.
     */
    static approximateCircularArcAsC1Bezier(firstParameter, lastParameter, radius, tolerance = 1e-5) {
        const sweep = lastParameter - firstParameter
        if (!Number.isFinite(sweep) || Math.abs(sweep) <= 1e-12) {
            return {
                degree: 1,
                controlPoints: [
                    [Trigonometry.cos(firstParameter), Trigonometry.sin(firstParameter)],
                    [Trigonometry.cos(lastParameter), Trigonometry.sin(lastParameter)]
                ],
                maximumError: 0
            }
        }
        const absoluteRadius = Math.max(Math.abs(Number(radius) || 0), 1e-12)
        const absoluteTolerance = Math.max(Math.abs(Number(tolerance) || 0), 1e-12)
        const cached = CircularArcApproximation.#getCachedCircularApproximation(firstParameter, lastParameter, absoluteRadius, absoluteTolerance)
        if (cached) {
            return cached
        }
        /**
         * Evaluates the physical circle before polynomial approximation.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {unknown} derivative Derivative used by the operation.
         * @returns {number[]} Value.
         */
        const evaluate = (parameter, derivative) => {
            const cosine = absoluteRadius * Trigonometry.cos(parameter)
            const sine = absoluteRadius * Trigonometry.sin(parameter)
            return derivative === 1 ? [-sine, cosine] : [cosine, sine]
        }
        const scaledFit = C1CurveApproximation.approximateC1Curve(
            Math.min(firstParameter, lastParameter),
            Math.max(firstParameter, lastParameter),
            evaluate,
            absoluteTolerance
        )
        const controlPoints = scaledFit.controlPoints.map((point) => point.map((value) => value / absoluteRadius))
        if (sweep < 0) {
            controlPoints.reverse()
        }
        const approximation = { degree: scaledFit.degree, controlPoints, maximumError: scaledFit.maximumError }
        return CircularArcApproximation.#storeCircularApproximation(firstParameter, lastParameter, absoluteRadius, absoluteTolerance, approximation)
    }

    /**
     * Evaluates one point on a C1 circular-arc approximation.
     *
     * @param {{controlPoints: number[][]}} approximation Circular approximation descriptor.
     * @param {number} angle Source circular parameter to evaluate.
     * @param {number} firstParameter Approximation-domain start angle.
     * @param {number} lastParameter Approximation-domain end angle.
     * @returns {number[]} Approximated unit-circle coordinates.
     */
    static evaluateApproximationPoint(approximation, angle, firstParameter, lastParameter) {
        const span = lastParameter - firstParameter
        if (!Array.isArray(approximation?.controlPoints) || approximation.controlPoints.length < 2 || Math.abs(span) <= 1e-12) {
            return [Math.cos(angle), Math.sin(angle)]
        }

        const parameter = Math.max(0, Math.min(1, (angle - firstParameter) / span))
        return CircularArcApproximation.#evaluateBezierPoint(approximation.controlPoints, parameter, CircularArcApproximation.#createBezierEvaluationWorkspace(approximation.controlPoints)).slice()
    }

    /**
     * Creates a reusable evaluator for a C1 circular-arc approximation.
     *
     * Derivatives are returned with respect to the source angular parameter, matching the curve
     * adaptor contract consumed by the tangential-deflection walker.
     *
     * @param {{controlPoints: number[][]}} approximation Circular approximation descriptor.
     * @param {number} firstParameter Approximation-domain start angle.
     * @param {number} lastParameter Approximation-domain end angle.
     * @returns {{evaluatePoint: (angle: number) => number[], evaluateDerivativeState: (angle: number) => {point: number[], tangent: number[], secondDerivative: number[]}}} Reusable planar evaluator.
     */
    static createApproximationEvaluation(approximation, firstParameter, lastParameter) {
        const controlPoints = approximation?.controlPoints ?? []
        const span = lastParameter - firstParameter
        const firstDerivativeControlPoints = CircularArcApproximation.#buildBezierDerivativeControlPoints(controlPoints)
        const secondDerivativeControlPoints = CircularArcApproximation.#buildBezierDerivativeControlPoints(firstDerivativeControlPoints)
        const pointWorkspace = CircularArcApproximation.#createBezierEvaluationWorkspace(controlPoints)
        const firstDerivativeWorkspace = CircularArcApproximation.#createBezierEvaluationWorkspace(firstDerivativeControlPoints)
        const secondDerivativeWorkspace = CircularArcApproximation.#createBezierEvaluationWorkspace(secondDerivativeControlPoints)

        /**
         * Converts one source angle into the normalized Bezier domain.
         *
         * @param {number} angle Source circular parameter.
         * @returns {number} Clamped normalized Bezier parameter.
         */
        const resolveParameter = (angle) => Math.max(0, Math.min(1, (angle - firstParameter) / span))

        /**
         * Evaluates one point on the reusable approximation.
         *
         * @param {number} angle Source circular parameter.
         * @returns {number[]} Unit-circle approximation point.
         */
        const evaluatePoint = (angle) => CircularArcApproximation.#evaluateBezierPoint(controlPoints, resolveParameter(angle), pointWorkspace).slice()

        /**
         * Evaluates point and derivatives on the reusable approximation.
         *
         * @param {number} angle Source circular parameter.
         * @returns {{point: number[], tangent: number[], secondDerivative: number[]}} Point and angular derivatives.
         */
        const evaluateDerivativeState = (angle) => {
            const parameter = resolveParameter(angle)
            return {
                point: CircularArcApproximation.#evaluateBezierPoint(controlPoints, parameter, pointWorkspace).slice(),
                tangent: CircularArcApproximation.#evaluateBezierPoint(firstDerivativeControlPoints, parameter, firstDerivativeWorkspace).map((value) => value / span),
                secondDerivative: CircularArcApproximation.#evaluateBezierPoint(secondDerivativeControlPoints, parameter, secondDerivativeWorkspace).map(
                    (value) => value / span ** 2
                )
            }
        }

        return {
            evaluatePoint,
            evaluateDerivativeState
        }
    }

    /**
     * Builds the control polygon of one Bezier derivative.
     *
     * @param {number[][]} controlPoints Source Bezier control points.
     * @returns {number[][]} First-derivative control points in normalized parameter space.
     * @private
     */
    static #buildBezierDerivativeControlPoints(controlPoints) {
        const degree = Math.max((controlPoints?.length ?? 0) - 1, 0)
        if (degree === 0) {
            return [[0, 0]]
        }
        return controlPoints
            .slice(0, -1)
            .map((point, index) => [degree * (controlPoints[index + 1][0] - point[0]), degree * (controlPoints[index + 1][1] - point[1])])
    }

    /**
     * Returns an owned clone of one exact circular approximation cache entry.
     *
     * @param {number} firstParameter First angular parameter.
     * @param {number} lastParameter Last angular parameter.
     * @param {number} absoluteRadius Normalized absolute circle radius.
     * @param {number} absoluteTolerance Normalized absolute error tolerance.
     * @returns {{degree: number, controlPoints: number[][], maximumError: number}|null} Owned approximation or null.
     * @private
     */
    static #getCachedCircularApproximation(firstParameter, lastParameter, absoluteRadius, absoluteTolerance) {
        for (const entry of CircularArcApproximation.#circularApproximationCache) {
            if (
                Object.is(entry.firstParameter, firstParameter) &&
                Object.is(entry.lastParameter, lastParameter) &&
                Object.is(entry.absoluteRadius, absoluteRadius) &&
                Object.is(entry.absoluteTolerance, absoluteTolerance)
            ) {
                return CircularArcApproximation.#cloneCircularApproximation(entry.approximation)
            }
        }
        return null
    }

    /**
     * Stores one exact circular approximation while keeping caller ownership separate.
     *
     * @param {number} firstParameter First angular parameter.
     * @param {number} lastParameter Last angular parameter.
     * @param {number} absoluteRadius Normalized absolute circle radius.
     * @param {number} absoluteTolerance Normalized absolute error tolerance.
     * @param {{degree: number, controlPoints: number[][], maximumError: number}} approximation Approximation to retain.
     * @returns {{degree: number, controlPoints: number[][], maximumError: number}} Original caller-owned approximation.
     * @private
     */
    static #storeCircularApproximation(firstParameter, lastParameter, absoluteRadius, absoluteTolerance, approximation) {
        if (CircularArcApproximation.#circularApproximationCache.length >= CircularArcApproximation.#CIRCULAR_APPROXIMATION_CACHE_LIMIT) {
            CircularArcApproximation.#circularApproximationCache.shift()
        }
        CircularArcApproximation.#circularApproximationCache.push({
            firstParameter,
            lastParameter,
            absoluteRadius,
            absoluteTolerance,
            approximation: CircularArcApproximation.#cloneCircularApproximation(approximation)
        })
        return approximation
    }

    /**
     * Clones one circular approximation so cached control points cannot be mutated by a caller.
     *
     * @param {{degree: number, controlPoints: number[][], maximumError: number}} approximation Source approximation.
     * @returns {{degree: number, controlPoints: number[][], maximumError: number}} Owned clone.
     * @private
     */
    static #cloneCircularApproximation(approximation) {
        return {
            degree: approximation.degree,
            controlPoints: approximation.controlPoints.map((point) => point.slice()),
            maximumError: approximation.maximumError
        }
    }

    /**
     * Creates one reusable de Casteljau workspace for an error scan.
     *
     * @param {number[][]} controlPoints Planar Bezier control points.
     * @returns {number[][]} Mutable evaluation workspace.
     * @private
     */
    static #createBezierEvaluationWorkspace(controlPoints) {
        return Array.from({ length: controlPoints.length }, () => [0, 0])
    }

    /**
     * Evaluates a planar Bezier curve with de Casteljau interpolation.
     *
     * @param {number[][]} controlPoints Planar Bezier control points.
     * @param {number} parameter Normalized parameter.
     * @param {number[][]} work Reusable de Casteljau workspace.
     * @returns {number[]} Evaluated point.
     * @private
     */
    static #evaluateBezierPoint(controlPoints, parameter, work) {
        for (let index = 0; index < controlPoints.length; index += 1) {
            work[index][0] = controlPoints[index][0]
            work[index][1] = controlPoints[index][1]
        }
        for (let level = 1; level < controlPoints.length; level += 1) {
            for (let index = 0; index < controlPoints.length - level; index += 1) {
                work[index][0] = work[index][0] * (1 - parameter) + work[index + 1][0] * parameter
                work[index][1] = work[index][1] * (1 - parameter) + work[index + 1][1] * parameter
            }
        }
        return work[0]
    }
}
