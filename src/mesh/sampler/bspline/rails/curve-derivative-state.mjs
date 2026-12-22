import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { TangentialDeflectionMetrics } from './tangential-deflection-metrics.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'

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
