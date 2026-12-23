import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'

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

/** Resolves curve derivative values for B-spline rail sampling. */
export class RailCurveDerivatives {
    /**
     * Resolves the continuity intervals a tangential-deflection walk uses for one curve.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} startParameter Interval start parameter.
     * @param {number} endParameter Interval end parameter.
     * @returns {number[]} Sorted interval boundary parameters.
     * @internal
     */
    static resolveBsplineContinuityIntervals(curve, startParameter, endParameter) {
        const lower = Math.min(startParameter, endParameter)
        const upper = Math.max(startParameter, endParameter)
        const knots = (curve?.knotVector ?? []).filter((value) => value > lower + 1e-9 && value < upper - 1e-9)
        const interiorKnots = [...new Set(knots)]
        const multiplicities = new Map()
        for (const knot of knots) {
            multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
        }
        // Local curve continuity maps continuity above C3 to unlimited continuity.
        // Treat a sufficiently smooth nonperiodic curve as a single interval.
        // Splitting at every knot would constrain the sampling step unnecessarily.
        if (curve?.periodic !== true && (interiorKnots.length === 0 || curve.degree - Math.max(...multiplicities.values()) > 3)) {
            return [lower, upper]
        }
        return [lower, ...interiorKnots, upper]
    }

    /**
     * Resolves the continuity interval that contains one parameter.
     *
     * @param {number} parameter Curve parameter.
     * @param {number[]} intervals Sorted continuity interval boundaries.
     * @param {number} previousIndex Previously resolved interval index.
     * @returns {number} Interval index.
     * @internal
     */
    static findBsplineContinuityIntervalIndex(parameter, intervals, previousIndex) {
        for (let intervalIndex = previousIndex; intervalIndex < intervals.length - 1; intervalIndex += 1) {
            if (parameter >= intervals[intervalIndex] && parameter <= intervals[intervalIndex + 1]) {
                return intervalIndex
            }
        }

        return Math.max(intervals.length - 2, 0)
    }

    /**
     * Inserts one numeric parameter into an ordered list unless it already exists.
     *
     * @param {number[]} parameters Ordered parameter list.
     * @param {number} parameter Parameter to insert.
     * @internal
     * @returns {void}
     */
    static insertSortedNumericParameter(parameters, parameter) {
        if (Number.isFinite(parameter)) {
            // Owner tessellations repeatedly contribute the entire shared polygon.
            // Locate its insertion boundary rather than rescanning that polygon for
            // every already retained node. The 1e-9 parameter tolerance duplicate test applies to
            // the immediate neighbors; ordering makes all other entries irrelevant.
            let lower = 0
            let upper = parameters.length
            let ordered = true
            while (lower < upper) {
                const middle = Math.floor((lower + upper) / 2)
                const value = parameters[middle]
                // A preceding NaN insertion has no total numeric order. If the
                // search meets one, preserve the original traversal around it.
                if (typeof value !== 'number' || Number.isNaN(value)) {
                    ordered = false
                    break
                }
                if (value < parameter) {
                    lower = middle + 1
                } else {
                    upper = middle
                }
            }
            if (ordered) {
                if (lower > 0 && Math.abs(parameters[lower - 1] - parameter) <= 1e-9) {
                    return
                }
                if (lower < parameters.length && Math.abs(parameters[lower] - parameter) <= 1e-9) {
                    return
                }
                parameters.splice(lower, 0, parameter)
                return
            }
        }

        // Preserve the existing non-finite fallback without imposing a total NaN order.
        for (let index = 0; index < parameters.length; index += 1) {
            if (Math.abs(parameters[index] - parameter) <= 1e-9) {
                return
            }
            if (parameters[index] > parameter) {
                parameters.splice(index, 0, parameter)
                return
            }
        }

        parameters.push(parameter)
    }

    /**
     * Estimates first- and second-derivative state for one B-spline parameter.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Curve parameter.
     * @param {{lengthUnitScale?: number, adaptorBounds?: number[]|null}} [options] Derivative evaluation options.
     * @returns {{point: number[], tangent: number[], secondDerivative: number[]}} Exact derivative state.
     * @internal
     */
    static evaluateBsplineCurveDerivativeState(curve, parameter, options = {}) {
        const lengthUnitScale = Math.max(Number(options?.lengthUnitScale) || 1, 1e-12)
        const derivativeLengthUnitScale = LengthUnitUtils.workingUnitScale(lengthUnitScale)
        if (curve?.type === 'bspline_curve' && !curve.weights) {
            const derivatives = RailCurveDerivatives.#evaluateNonRationalBsplineCurveDerivativeState(
                curve,
                parameter,
                derivativeLengthUnitScale,
                options.adaptorBounds
            )
            return {
                point: derivatives[0] ?? [0, 0, 0],
                tangent: derivatives[1] ?? [0, 0, 0],
                secondDerivative: derivatives[2] ?? [0, 0, 0]
            }
        }

        const derivatives = BsplineCurve.evaluateDerivatives(curve, parameter, 2, { adaptorBounds: options.adaptorBounds })
        const scaledDerivatives =
            lengthUnitScale === 1
                ? derivatives
                : BsplineCurve.evaluateDerivatives(
                      {
                          ...curve,
                          controlPoints: curve.controlPoints.map((controlPoint) =>
                              controlPoint.map((component) => component * derivativeLengthUnitScale)
                          )
                      },
                      parameter,
                      2,
                      { adaptorBounds: options.adaptorBounds }
                  )

        return {
            point: derivatives[0] ?? [0, 0, 0],
            tangent: scaledDerivatives[1] ?? [0, 0, 0],
            secondDerivative: scaledDerivatives[2] ?? [0, 0, 0]
        }
    }

    /**
     * Estimates the curve step for one linear-extrusion rail probe.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Curve parameter.
     * @param {number} curvatureDeflection Target curvature deflection.
     * @param {number} minLength Minimum segment length.
     * @param {{evaluation?: {evaluateDerivativeState: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]}, derivativesInWorkingUnits?: boolean}, lengthUnitScale?: number, onStepEstimate?: (estimate: object) => void}} [options] Optional face-local evaluation helpers and diagnostics.
     * @returns {{point: number[], step: number, notDone: boolean}} Estimated probe step.
     * @internal
     */
    static estimateLinearExtrusionCurveStep(curve, parameter, curvatureDeflection, minLength, options = {}) {
        const lengthUnitScale = Math.max(Number(options?.lengthUnitScale) || 1, 1e-12)
        const usesFaceLocalDerivative = typeof options.evaluation?.evaluateDerivativeState === 'function'
        const derivativeState = usesFaceLocalDerivative
            ? options.evaluation.evaluateDerivativeState(parameter)
            : RailCurveDerivatives.evaluateBsplineCurveDerivativeState(curve, parameter, { lengthUnitScale })
        const derivativesInWorkingUnits =
            usesFaceLocalDerivative &&
            (options.evaluation?.derivativesInWorkingUnits === true || options.evaluation?.coordinatesInWorkingUnits === true)
        const derivativeScale = derivativesInWorkingUnits ? 1 : lengthUnitScale
        const tangent =
            usesFaceLocalDerivative && derivativeScale !== 1
                ? derivativeState.tangent.map((component) => component * derivativeScale)
                : derivativeState.tangent
        const secondDerivative =
            usesFaceLocalDerivative && derivativeScale !== 1
                ? derivativeState.secondDerivative.map((component) => component * derivativeScale)
                : derivativeState.secondDerivative
        const tangentLength = TangentialDeflectionMetrics.vectorLength(tangent)
        const secondDerivativeLength = TangentialDeflectionMetrics.vectorLength(secondDerivative)
        /**
         * Computes emit estimate for curve derivative state.
         * @param {{ point: number[], step: number, notDone: boolean, crossMagnitude: number, curvatureMagnitude: number }} estimate Estimate used by the operation.
         * @returns {{ point: number[], step: number, notDone: boolean, crossMagnitude: number, curvatureMagnitude: number }} Value produced by the current operation.
         */
        const emitEstimate = (estimate) => {
            options.onStepEstimate?.({
                parameter,
                tangent: tangent.slice(),
                secondDerivative: secondDerivative.slice(),
                tangentLength,
                secondDerivativeLength,
                ...estimate
            })
            return estimate
        }

        // Curve parameter step estimation uses linear tolerance after
        // conversion to working units. Numerical curvature below this threshold
        // must leave the previous step unchanged, including on nominally linear spans.
        if (tangentLength > 1e-7 && secondDerivativeLength > 1e-7) {
            const crossX = secondDerivative[1] * tangent[2] - secondDerivative[2] * tangent[1]
            const crossY = secondDerivative[2] * tangent[0] - secondDerivative[0] * tangent[2]
            const crossZ = secondDerivative[0] * tangent[1] - secondDerivative[1] * tangent[0]
            const crossMagnitude = Math.sqrt(crossX * crossX + crossY * crossY + crossZ * crossZ)
            const curvatureMagnitude = crossMagnitude / tangentLength
            const step = Math.sqrt((8 * Math.max(curvatureDeflection * derivativeScale, minLength * derivativeScale)) / curvatureMagnitude)
            // The quotient of an unlimited deflection and an overflowed curvature is undefined.
            // The walk keeps its previous step then, as it does without measurable curvature.
            if (curvatureMagnitude > 1e-7 && !Number.isNaN(step)) {
                return emitEstimate({
                    point: derivativeState.point,
                    step,
                    notDone: false,
                    crossMagnitude,
                    curvatureMagnitude
                })
            }
        }

        return emitEstimate({
            point: derivativeState.point,
            step: 0,
            notDone: true,
            crossMagnitude: 0,
            curvatureMagnitude: 0
        })
    }

    /**
     * Evaluates non-rational B-spline derivatives through the curve adaptor.
     *
     * At the retained endpoints use local second derivatives. Use the polynomial cache
     * inside the interval. The second derivative boundary point follows the same local span as its
     * derivatives, including periodic seams outside the principal period.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Curve parameter.
     * @param {number} lengthUnitScale Source-to-model unit scale.
     * @param {number[]|null} [adaptorBounds=null] Retained topological edge interval.
     * @returns {number[][]} Point, tangent, and second derivative in document units.
     * @private
     */
    static #evaluateNonRationalBsplineCurveDerivativeState(curve, parameter, lengthUnitScale = 1, adaptorBounds = null) {
        const scaledCurve =
            lengthUnitScale === 1
                ? curve
                : {
                      ...curve,
                      controlPoints: curve.controlPoints.map((controlPoint) => controlPoint.map((component) => component * lengthUnitScale))
                  }
        // Within a polynomial span the second derivative calculation already gives the exact position.
        // The point must stay in source units when derivative transfer uses another scale.
        if (lengthUnitScale === 1) {
            const cached = BsplineCurve.evaluateCachedInteriorDerivatives(curve, parameter, { adaptorBounds })
            if (cached) {
                return cached
            }
        }
        const domainStart = adaptorBounds?.[0] ?? curve.domain?.[0] ?? curve.knotVector?.[curve.degree] ?? parameter
        const domainEnd = adaptorBounds?.[1] ?? curve.domain?.[1] ?? curve.knotVector?.[curve.knotVector.length - curve.degree - 1] ?? parameter
        const isBoundary = parameter === domainStart || parameter === domainEnd
        const derivatives = isBoundary
            ? (BsplineCurve.evaluateLocalDerivatives(scaledCurve, parameter, 2, { adaptorBounds: adaptorBounds ?? curve.domain }) ??
              BsplineCurve.evaluateDerivatives(scaledCurve, parameter, 2))
            : BsplineCurve.evaluateDerivatives(scaledCurve, parameter, 2)
        const point = isBoundary
            ? lengthUnitScale === 1
                ? derivatives[0]
                : BsplineCurve.evaluateLocalDerivatives(curve, parameter, 2, { adaptorBounds: adaptorBounds ?? curve.domain })?.[0]
            : BsplineCurve.evaluatePoint(curve, parameter)
        return [point ?? BsplineCurve.evaluatePoint(curve, parameter), derivatives[1] ?? [0, 0, 0], derivatives[2] ?? [0, 0, 0]]
    }
}
