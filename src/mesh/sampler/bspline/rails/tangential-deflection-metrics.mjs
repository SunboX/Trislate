import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'

/** Evaluates geometric error and curvature for the tangential deflection sampler. */
export class TangentialDeflectionMetrics {
    /**
     * Computes vector length with the same operation order as the evaluator 3D norm.
     *
     * The tangential-deflection predicates can change after a single rounding step.
     * Compute vector and cross-product lengths from the direct sum of squares
     * to avoid the intermediate scaling performed by `Math.hypot()`.
     *
     * @param {number[]} vector 3D vector.
     * @returns {number} Euclidean vector length.
     * @internal
     */
    static vectorLength(vector) {
        return Math.sqrt(vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2])
    }

    /**
     * Estimates the maximum chord deflection inside one accepted curve interval.
     *
     * The solver estimates this extremum by minimizing the negated point-to-line distance over the whole
     * interval with Brent minimization, then falls back to PSO if that local optimizer fails. The
     * JavaScript path implements that first stage directly and falls back to a dense local search only if
     * the Brent-style pass does not converge numerically.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} firstParameter Interval start parameter.
     * @param {number} lastParameter Interval end parameter.
     * @param {{evaluation?: {evaluatePoint: (parameter: number) => number[]}, parameterTolerance?: number, onRefinementStep?: (step: object) => void}} [options] Optional face-local evaluation helpers, parameter tolerances, and diagnostics.
     * @returns {{parameter: number, deflection: number}} Maximum-deflection probe.
     * @internal
     */
    static estimateCurveIntervalMaximumDeflection(curve, firstParameter, lastParameter, options = {}) {
        const evaluation = options.evaluation ?? null
        const evaluatePoint = evaluation?.evaluatePoint ?? ((parameter) => BsplineCurve.evaluatePoint(curve, parameter))
        const firstPoint = evaluatePoint(firstParameter)
        let linePoint = evaluatePoint(lastParameter)
        if (PlanarGeometry.squaredDistance3D(firstPoint, linePoint) <= 1e-14) {
            linePoint = evaluatePoint(firstParameter + (lastParameter - firstParameter) * 0.01)
        }

        const parameterTolerance = Math.max(Number(options.parameterTolerance) || 0, 1e-9)
        const relativeTolerance = Math.max(1e-3, (2 * parameterTolerance) / Math.max(Math.abs(firstParameter) + Math.abs(lastParameter), 1e-9))
        const maximum = TangentialDeflectionMetrics.#maximizeCurveIntervalLineDeflectionSquared(
            firstParameter,
            lastParameter,
            (parameter) => TangentialDeflectionMetrics.#squarePointDistanceToLine(evaluatePoint(parameter), firstPoint, linePoint),
            relativeTolerance,
            parameterTolerance,
            options.onRefinementStep
        )

        return {
            parameter: maximum.parameter,
            deflection: Math.sqrt(Math.max(maximum.deflectionSquared, 0))
        }
    }

    /**
     * Resolves the squared distance from one point to one infinite line.
     *
     * @param {number[]} point Point to measure.
     * @param {number[]} firstPoint Line origin.
     * @param {number[]} lastPoint Another point on the line.
     * @returns {number} Squared point-to-line distance.
     * @private
     */
    static #squarePointDistanceToLine(point, firstPoint, lastPoint) {
        // Brent evaluates this distance at every probe, so the coordinate triple direction, offset and cross
        // product stay in scalar components with the same operation order as the vector helpers.
        const directionX = lastPoint[0] - firstPoint[0]
        const directionY = lastPoint[1] - firstPoint[1]
        const directionZ = lastPoint[2] - firstPoint[2]
        const directionLength = Math.sqrt(directionX * directionX + directionY * directionY + directionZ * directionZ)
        if (directionLength <= 1e-9) {
            return PlanarGeometry.squaredDistance3D(point, firstPoint)
        }

        const unitX = directionX / directionLength
        const unitY = directionY / directionLength
        const unitZ = directionZ / directionLength
        const offsetX = point[0] - firstPoint[0]
        const offsetY = point[1] - firstPoint[1]
        const offsetZ = point[2] - firstPoint[2]
        const crossX = offsetY * unitZ - offsetZ * unitY
        const crossY = offsetZ * unitX - offsetX * unitZ
        const crossZ = offsetX * unitY - offsetY * unitX
        return crossX * crossX + crossY * crossY + crossZ * crossZ
    }

    /**
     * Maximizes one scalar line-deflection function over a bounded interval with a Brent-style search.
     *
     * Apply Brent minimization to the negated point-to-line distance.
     * For a shallow maximum, rounding of the search steps can determine
     * which side of the interval receives the refinement point.
     *
     * @param {number} lower Interval start parameter.
     * @param {number} upper Interval end parameter.
     * @param {(parameter: number) => number} evaluateDeflectionSquared Squared-deflection evaluator.
     * @param {number} relativeTolerance Brent relative tolerance.
     * @param {number} parameterTolerance Brent absolute parameter tolerance.
     * @param {(step: object) => void} [onStep] Optional diagnostic callback.
     * @returns {{parameter: number, deflectionSquared: number}} Maximum-deflection probe.
     * @private
     */
    static #maximizeCurveIntervalLineDeflectionSquared(
        lower,
        upper,
        evaluateDeflectionSquared,
        relativeTolerance,
        parameterTolerance,
        onStep = null
    ) {
        // The Brent minimization deliberately stores `CGOLD` at this truncated precision.
        // Retaining the literal is observable in the final curve parameter after several Brent steps.
        const goldenRatioCoefficient = 0.381966
        /**
         * Evaluates minimum.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number} Minimum.
         */
        const evaluateMinimum = (parameter) => {
            const value = -evaluateDeflectionSquared(parameter)
            onStep?.({ type: 'value', parameter, value })
            return value
        }
        let intervalLower = lower < upper ? lower : upper
        let intervalUpper = lower > upper ? lower : upper
        let current = (lower + upper) * 0.5
        let previousBest = current
        let previousPreviousBest = current
        let currentValue = evaluateMinimum(current)
        let previousBestValue = currentValue
        let previousPreviousBestValue = currentValue
        let previousOffset = 0
        let step = Number.MAX_VALUE
        onStep?.({ type: 'start', firstParameter: intervalLower, lastParameter: intervalUpper })

        for (let iteration = 0; iteration < 100; iteration += 1) {
            const intervalMidpoint = (intervalLower + intervalUpper) * 0.5
            const tolerance = relativeTolerance * Math.abs(current) + parameterTolerance
            const doubledTolerance = tolerance * 2
            if (current <= doubledTolerance + intervalLower && current >= intervalUpper - doubledTolerance) {
                onStep?.({ type: 'end', parameter: current, deflectionSquared: Math.max(-currentValue, 0) })
                return {
                    parameter: current,
                    deflectionSquared: Math.max(-currentValue, 0)
                }
            }

            if (Math.abs(previousOffset) > tolerance) {
                const r = (current - previousBest) * (currentValue - previousPreviousBestValue)
                let q = (current - previousPreviousBest) * (currentValue - previousBestValue)
                let p = (current - previousPreviousBest) * q - (current - previousBest) * r
                q = 2 * (q - r)
                if (q > 0) {
                    p = -p
                }
                q = Math.abs(q)
                const previousStep = previousOffset
                previousOffset = step
                if (
                    Math.abs(p) >= Math.abs(0.5 * q * previousStep) ||
                    p <= q * (intervalLower - current) ||
                    p >= q * (intervalUpper - current)
                ) {
                    previousOffset = current >= intervalMidpoint ? intervalLower - current : intervalUpper - current
                    step = goldenRatioCoefficient * previousOffset
                } else {
                    step = p / q
                    const candidate = current + step
                    if (candidate - intervalLower < doubledTolerance || intervalUpper - candidate < doubledTolerance) {
                        step = Math.sign(intervalMidpoint - current || 1) * tolerance
                    }
                }
            } else {
                previousOffset = current >= intervalMidpoint ? intervalLower - current : intervalUpper - current
                step = goldenRatioCoefficient * previousOffset
            }

            const candidate = Math.abs(step) >= tolerance ? current + step : current + Math.sign(step || 1) * tolerance
            const candidateValue = evaluateMinimum(candidate)
            if (candidateValue <= currentValue) {
                if (candidate >= current) {
                    intervalLower = current
                } else {
                    intervalUpper = current
                }

                previousPreviousBest = previousBest
                previousBest = current
                current = candidate
                previousPreviousBestValue = previousBestValue
                previousBestValue = currentValue
                currentValue = candidateValue
            } else {
                if (candidate < current) {
                    intervalLower = candidate
                } else {
                    intervalUpper = candidate
                }

                if (candidateValue <= previousBestValue || previousBest === current) {
                    previousPreviousBest = previousBest
                    previousBest = candidate
                    previousPreviousBestValue = previousBestValue
                    previousBestValue = candidateValue
                } else if (
                    candidateValue <= previousPreviousBestValue ||
                    previousPreviousBest === current ||
                    previousPreviousBest === previousBest
                ) {
                    previousPreviousBest = candidate
                    previousPreviousBestValue = candidateValue
                }
            }
        }

        return TangentialDeflectionMetrics.#maximizeCurveIntervalLineDeflectionSquaredFallback(lower, upper, evaluateDeflectionSquared)
    }

    /**
     * Falls back to a dense local maximum search when the Brent-style interval search does not converge.
     *
     * @param {number} lower Interval start parameter.
     * @param {number} upper Interval end parameter.
     * @param {(parameter: number) => number} evaluateDeflectionSquared Squared-deflection evaluator.
     * @returns {{parameter: number, deflectionSquared: number}} Maximum-deflection probe.
     * @private
     */
    static #maximizeCurveIntervalLineDeflectionSquaredFallback(lower, upper, evaluateDeflectionSquared) {
        const sampleCount = 128
        const step = (upper - lower) / sampleCount
        let bestParameter = lower
        let bestDeflectionSquared = evaluateDeflectionSquared(lower)

        for (let sampleIndex = 1; sampleIndex <= sampleCount; sampleIndex += 1) {
            const parameter = lower + step * sampleIndex
            const deflectionSquared = evaluateDeflectionSquared(parameter)
            if (deflectionSquared > bestDeflectionSquared) {
                bestDeflectionSquared = deflectionSquared
                bestParameter = parameter
            }
        }

        return {
            parameter: bestParameter,
            deflectionSquared: bestDeflectionSquared
        }
    }

    /**
     * Estimates the angular deviation a midpoint introduces inside one chord interval.
     *
     * @param {number[]} firstPoint Interval start point.
     * @param {number[]} midpoint Interval midpoint probe.
     * @param {number[]} lastPoint Interval end point.
     * @returns {number} Midpoint angular deviation.
     * @internal
     */
    static estimateTangentialSegmentAngle(firstPoint, midpoint, lastPoint) {
        const firstVector = [midpoint[0] - firstPoint[0], midpoint[1] - firstPoint[1], midpoint[2] - firstPoint[2]]
        const secondVector = [lastPoint[0] - midpoint[0], lastPoint[1] - midpoint[1], lastPoint[2] - midpoint[2]]
        const firstLength = TangentialDeflectionMetrics.vectorLength(firstVector)
        const secondLength = TangentialDeflectionMetrics.vectorLength(secondVector)
        if (firstLength <= 1e-9 || secondLength <= 1e-9) {
            return 0
        }

        return TangentialDeflectionMetrics.vectorLength(Vector3.cross(firstVector, secondVector)) / (firstLength * secondLength)
    }
}
