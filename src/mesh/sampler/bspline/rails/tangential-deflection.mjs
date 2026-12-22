import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingTangentialCurve } from './working-tangential-curve-evaluation.mjs'
import { TangentialDeflectionMetrics } from './tangential-deflection-metrics.mjs'
import { RetainedEdgeDiscretization } from './retained-edge-discretization.mjs'
import { RailCurveDerivatives } from './curve-derivative-state.mjs'
import { WalkProgress } from './walk-progress.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { DEFAULT_ANGULAR_DEFLECTION } from '../../core.mjs'

/** Samples curve rails with tangential deflection rules. */
export class TangentialDeflection {
    static #ONE_THIRD = 0.3333333333333333333333333333

    /**
     * Surface evaluation options shared by all segment subdivisions. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Midpoint UV used to test each segment. Every surface position evaluator
     * reads both coordinates before returning and none retains its UV argument, and the split
     * recursion starts only after the midpoint point has been evaluated, so one pair is reused.
     */
    static #midpointUv = [0.5, 0.5]

    /**
     * Discretizes a transferred ellipse once for all owners of its physical edge.
     * Sample the 3D curve before checking the deflection of
     * the pcurves. Share just that first walk. A different trim, placement or mesh repair
     * deflection requires a new walk even when the ellipse stays the same.
     * @param {{type: string, origin: number[], xAxis: number[], yAxis: number[], majorRadius: number, minorRadius: number}} ellipse
     * Analytic ellipse in document units.
     * @param {number} start First parameter in caller orientation.
     * @param {number} end Last parameter in caller orientation.
     * @param {{linearDeflection: number, angularDeflection: number, lengthUnitScale?: number, minimumCurveLength?: number,
     * supportTransform?: number[][], workingSurfaceTransform?: number[][]}} settings Edge budget, units and placement.
     * @returns {number[]} Curve parameters in caller orientation, owned by the caller.
     */
    static resolveEllipseParameters(ellipse, start, end, settings) {
        const working = WorkingTangentialCurve.buildEllipseEvaluation(ellipse, settings)
        // Curve tessellation setup raises the minimum for all conics to four points.
        const options = { minimumPointCount: 4 }
        const budget = TangentialDeflection.#resolveBudget(settings, options, working !== null)
        const inputs = [
            start,
            end,
            Number(settings?.lengthUnitScale) || 1,
            budget.curvatureDeflection,
            budget.minimumLength,
            budget.angularDeflection,
            budget.parameterTolerance,
            options.minimumPointCount,
            1
        ]
        return RetainedEdgeDiscretization.resolve(ellipse, inputs, settings, () => {
            const evaluation = working ?? WorkingTangentialCurve.buildLocalEllipseEvaluation(ellipse)
            return TangentialDeflection.#walkParameters(ellipse, start, end, settings, options, evaluation, budget)
        })
    }

    /**
     * Samples B-spline parameters through the tangential-deflection parameter walk.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `degree`.
     * @param {number} startParameter Start parameter used by the operation.
     * @param {number} endParameter End parameter used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `minimumCurveLength`, `workingLinearDeflection`.
     * @param {object} [options={}] Optional overrides for this operation with `minimumPointCount`, `parameterTolerance`, `onWalkStep`.
     * @returns {number[]} Tangential deflection B-spline parameters.
     */
    static resolveBsplineParameters(curve, startParameter, endParameter, settings, options = {}) {
        const evaluation = options.evaluation ?? null
        if (
            evaluation !== null ||
            curve?.type !== 'bspline_curve' ||
            !Array.isArray(curve.controlPoints) ||
            options.onWalkStep ||
            options.onStepEstimate ||
            options.onRefinementStep
        ) {
            const adaptor = evaluation ?? TangentialDeflection.#buildAdaptor(curve, startParameter, endParameter, settings)
            const budget = TangentialDeflection.#resolveBudget(settings, options, adaptor?.coordinatesInWorkingUnits === true)
            return TangentialDeflection.#walkParameters(curve, startParameter, endParameter, settings, options, adaptor, budget)
        }
        // Without a supplied evaluation curve sampling walks the transferred 3D curve in working coordinates.
        // Its result then depends on the descriptor, the placement and these numbers alone.
        // Adaptive curve sampling always runs upward, so both edge orientations share one increasing result.
        const firstParameter = Math.min(startParameter, endParameter)
        const lastParameter = Math.max(startParameter, endParameter)
        const budget = TangentialDeflection.#resolveBudget(settings, options, true)
        const inputs = [
            firstParameter,
            lastParameter,
            Number(settings?.lengthUnitScale) || 1,
            budget.curvatureDeflection,
            budget.minimumLength,
            budget.angularDeflection,
            budget.parameterTolerance,
            Number(options.minimumPointCount) || 0,
            options.refineIntervals === false ? 0 : 1
        ]
        const parameters = RetainedEdgeDiscretization.resolve(curve, inputs, settings, () =>
            TangentialDeflection.#walkParameters(
                curve,
                firstParameter,
                lastParameter,
                settings,
                options,
                TangentialDeflection.#buildAdaptor(curve, firstParameter, lastParameter, settings),
                budget
            )
        )
        return startParameter > endParameter ? parameters.reverse() : parameters
    }

    /**
     * Builds the transferred 3D adaptor over the increasing edge interval.
     * @param {object} curve Curve descriptor.
     * @param {number} startParameter Caller-oriented interval start.
     * @param {number} endParameter Caller-oriented interval end.
     * @param {object} settings Edge settings with unit scale and placement.
     * @returns {object|null} Working-unit evaluator, or null for a curve without B-spline poles.
     */
    static #buildAdaptor(curve, startParameter, endParameter, settings) {
        return WorkingTangentialCurve.buildOrderedEvaluation(curve, settings, [
            Math.min(startParameter, endParameter),
            Math.max(startParameter, endParameter)
        ])
    }

    /**
     * Derives the tolerances curve tessellation setup passes to tangential deflection sampling.
     * @param {object} settings Edge settings with deflections, minimum length and unit scale.
     * @param {{parameterTolerance?: number}} options Walk options; only the parametric tolerance is read.
     * @param {boolean} inWorkingUnits Whether the adaptor evaluates in transferred coordinates.
     * @returns {{curvatureDeflection: number, minimumLength: number, angularDeflection: number, parameterTolerance: number}} Tolerances in adaptor coordinates.
     */
    static #resolveBudget(settings, options, inWorkingUnits) {
        const coordinateScale = inWorkingUnits ? Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12) : 1
        const hasOrderedWorkingDeflection =
            inWorkingUnits &&
            Number.isFinite(Number(settings?.workingLinearDeflection)) &&
            Number(settings?.workingDeflectionSource) === Number(settings?.linearDeflection)
        const linearDeflection = Math.max(
            hasOrderedWorkingDeflection
                ? Number(settings.workingLinearDeflection)
                : (Number(settings?.linearDeflection) || 0) * coordinateScale,
            1e-9
        )
        // Curve tessellation setup floors the halved edge deflection
        // at linear tolerance in transferred coordinates, before curve sampling starts.
        const workingScale = Number(settings?.workingLengthScale ?? settings?.lengthUnitScale) || 1
        const coordinateResolution = inWorkingUnits ? 1e-7 : 1e-7 / workingScale
        const workingMinimum = inWorkingUnits ? TangentialDeflection.#workingMinimum(settings) : null
        return {
            curvatureDeflection: Math.max(linearDeflection * 0.5, coordinateResolution),
            minimumLength: Math.max(
                workingMinimum !== null
                    ? workingMinimum
                    : Number.isFinite(Number(settings?.minimumCurveLength))
                      ? Number(settings.minimumCurveLength) * coordinateScale
                      : linearDeflection * 0.1,
                coordinateResolution
            ),
            angularDeflection: Math.max(Number(settings?.angularDeflection) || DEFAULT_ANGULAR_DEFLECTION, 1e-7),
            // Tangential deflection sampling defaults to a 1e-9 parametric tolerance.
            parameterTolerance:
                Number.isFinite(options.parameterTolerance) && options.parameterTolerance > 0 ? options.parameterTolerance : 1e-9
        }
    }

    /**
     * Runs adaptive curve sampling for one adaptor and tolerance budget.
     * @param {object} curve Curve descriptor with `domain`, `degree` and knots.
     * @param {number} startParameter Caller-oriented interval start.
     * @param {number} endParameter Caller-oriented interval end.
     * @param {object} settings Edge settings with unit scale and placement.
     * @param {object} options Walk options with `minimumPointCount`, `refineIntervals` and diagnostic callbacks.
     * @param {object|null} evaluation Adaptor, or null to evaluate the descriptor itself.
     * @param {{curvatureDeflection: number, minimumLength: number, angularDeflection: number, parameterTolerance: number}} budget Tolerances in adaptor coordinates.
     * @returns {number[]} New parameter array in caller orientation.
     */
    static #walkParameters(curve, startParameter, endParameter, settings, options, evaluation, budget) {
        const firstParameter = Math.min(startParameter, endParameter)
        const lastParameter = Math.max(startParameter, endParameter)
        const { curvatureDeflection, minimumLength, angularDeflection, parameterTolerance } = budget
        const preciseAngularDeflection = angularDeflection * 0.5
        // Meshing halves the edge angular deflection once at tessellator setup, then applies
        // the midpoint angular criterion with the same additional `* 0.5` factor for every adaptor,
        // including face-local curve-on-surface paths.
        const angleMaximum = preciseAngularDeflection * 0.5
        const angleTolerance = Math.min(Math.max(preciseAngularDeflection * 0.01, 1e-7), 1e-2)
        const onWalkStep = typeof options.onWalkStep === 'function' ? options.onWalkStep : null
        const onStepEstimate = typeof options.onStepEstimate === 'function' ? options.onStepEstimate : null
        const evaluatePoint = evaluation?.evaluatePoint ?? ((parameter) => BsplineCurve.evaluatePoint(curve, parameter))
        const parameters = [firstParameter]
        const acceptedPoints = [evaluatePoint(firstParameter)]
        const lastPoint = evaluatePoint(lastParameter)
        const continuityIntervals =
            evaluation?.resolveContinuityIntervals?.(firstParameter, lastParameter) ??
            RailCurveDerivatives.resolveBsplineContinuityIntervals(curve, firstParameter, lastParameter)
        let currentParameter = firstParameter
        let savedStep = (lastParameter - firstParameter) * TangentialDeflection.#ONE_THIRD
        let stepState = RailCurveDerivatives.estimateLinearExtrusionCurveStep(curve, currentParameter, curvatureDeflection, minimumLength, {
            evaluation,
            lengthUnitScale: settings?.lengthUnitScale,
            onStepEstimate
        })
        let currentPoint = stepState.point
        let stepComputationNotDone = true
        let step = savedStep
        if (!stepState.notDone) {
            step = stepState.step
            stepComputationNotDone = false
        }

        if (stepComputationNotDone || step > 5 * savedStep) {
            const baselineX = lastPoint[0] - currentPoint[0]
            const baselineY = lastPoint[1] - currentPoint[1]
            const baselineZ = lastPoint[2] - currentPoint[2]
            const baselineLength = Math.sqrt(baselineX * baselineX + baselineY * baselineY + baselineZ * baselineZ)
            if (baselineLength > 1e-7) {
                let isLine = true
                // Probe at least the requested minimum number of points before deciding
                // that the adaptor is a line. Omitting that floor can enter linear sampling
                // instead of the curved walk's alternating midpoint-insertion pass.
                const probeCount = Math.max((Number(curve.degree) || 0) + 1, Number(options.minimumPointCount) || 2, 3)
                let fallbackParameter = firstParameter
                for (let intervalIndex = 0; intervalIndex < continuityIntervals.length - 1 && isLine; intervalIndex += 1) {
                    const intervalStart = continuityIntervals[intervalIndex]
                    const intervalEnd = continuityIntervals[intervalIndex + 1]
                    const delta = (intervalEnd - intervalStart) / probeCount
                    for (let probeIndex = 1; probeIndex <= probeCount && isLine; probeIndex += 1) {
                        fallbackParameter = intervalStart + probeIndex * delta
                        const probePoint = evaluatePoint(fallbackParameter)
                        const probeX = probePoint[0] - currentPoint[0]
                        const probeY = probePoint[1] - currentPoint[1]
                        const probeZ = probePoint[2] - currentPoint[2]
                        const probeLength = Math.sqrt(probeX * probeX + probeY * probeY + probeZ * probeZ)
                        if (probeLength > 1e-7) {
                            const crossLength = TangentialDeflection.#crossLength(probeX, probeY, probeZ, baselineX, baselineY, baselineZ)
                            isLine = crossLength / (baselineLength * probeLength) < angleTolerance
                        }
                    }
                }

                if (isLine) {
                    return TangentialDeflection.buildLinearParameterRange(
                        firstParameter,
                        lastParameter,
                        startParameter,
                        endParameter,
                        options.minimumPointCount
                    )
                }

                stepState = RailCurveDerivatives.estimateLinearExtrusionCurveStep(
                    curve,
                    Math.min(Math.max(fallbackParameter, curve.domain?.[0] ?? fallbackParameter), curve.domain?.[1] ?? fallbackParameter),
                    curvatureDeflection,
                    minimumLength,
                    {
                        evaluation,
                        lengthUnitScale: settings?.lengthUnitScale,
                        onStepEstimate
                    }
                )
                if (!stepState.notDone) {
                    step = stepState.step
                    stepComputationNotDone = false
                }
            } else {
                step = (lastParameter - firstParameter) / 2.1
                const midpoint = evaluatePoint(firstParameter + step)
                if (CircularRailSampling.pointDistance(midpoint, currentPoint) < 1e-7) {
                    return TangentialDeflection.buildLinearParameterRange(
                        firstParameter,
                        lastParameter,
                        startParameter,
                        endParameter,
                        options.minimumPointCount
                    )
                }
            }
        }

        if (step > savedStep) {
            step = savedStep
        } else {
            savedStep = step
        }

        if (step < parameterTolerance) {
            step = lastParameter - firstParameter
            if (step < parameterTolerance) {
                return TangentialDeflection.buildLinearParameterRange(
                    firstParameter,
                    lastParameter,
                    startParameter,
                    endParameter,
                    options.minimumPointCount
                )
            }
        }

        let morePoints = true
        let nextParameter = firstParameter
        let previousAcceptedPoint = acceptedPoints[0]
        let currentIntervalIndex = 0
        let nextIntervalIndex = 0
        let shouldCheckContinuityJump = false
        const progress = new WalkProgress(firstParameter, parameterTolerance)
        while (morePoints) {
            currentIntervalIndex = RailCurveDerivatives.findBsplineContinuityIntervalIndex(currentParameter, continuityIntervals, currentIntervalIndex)
            nextParameter += step
            if (nextParameter >= lastParameter) {
                nextParameter = lastParameter
                currentPoint = lastPoint
                step = nextParameter - currentParameter
                savedStep = step
            } else {
                currentPoint = evaluatePoint(nextParameter)
            }

            let angularCoefficient = 0
            let deflectionCoefficient = 0
            let tooLarge = false
            let correction = true
            let tooSmall = false
            while (correction) {
                if (shouldCheckContinuityJump) {
                    nextIntervalIndex = RailCurveDerivatives.findBsplineContinuityIntervalIndex(nextParameter, continuityIntervals, currentIntervalIndex)
                    if (nextIntervalIndex > currentIntervalIndex) {
                        const intervalStep =
                            (continuityIntervals[currentIntervalIndex + 1] - continuityIntervals[currentIntervalIndex]) * TangentialDeflection.#ONE_THIRD
                        if (step > intervalStep) {
                            step = intervalStep
                            nextParameter = Math.min(currentParameter + step, lastParameter)
                            currentPoint = evaluatePoint(nextParameter)
                        }
                    }
                }

                const midpointParameter = (currentParameter + nextParameter) * 0.5
                const midpoint = evaluatePoint(midpointParameter)
                // Tangential deflection sampling's chord vectors are kept as scalar components; each
                // component, length and cross-product magnitude uses the 3D vector arithmetic order.
                const previousToCurrentX = currentPoint[0] - previousAcceptedPoint[0]
                const previousToCurrentY = currentPoint[1] - previousAcceptedPoint[1]
                const previousToCurrentZ = currentPoint[2] - previousAcceptedPoint[2]
                const previousToMidpointX = midpoint[0] - previousAcceptedPoint[0]
                const previousToMidpointY = midpoint[1] - previousAcceptedPoint[1]
                const previousToMidpointZ = midpoint[2] - previousAcceptedPoint[2]
                const previousToCurrentLength = Math.sqrt(
                    previousToCurrentX * previousToCurrentX + previousToCurrentY * previousToCurrentY + previousToCurrentZ * previousToCurrentZ
                )
                deflectionCoefficient =
                    previousToCurrentLength > minimumLength
                        ? TangentialDeflection.#crossLength(
                              previousToCurrentX,
                              previousToCurrentY,
                              previousToCurrentZ,
                              previousToMidpointX,
                              previousToMidpointY,
                              previousToMidpointZ
                          ) /
                          (previousToCurrentLength * curvatureDeflection)
                        : 0

                const midpointToCurrentX = currentPoint[0] - midpoint[0]
                const midpointToCurrentY = currentPoint[1] - midpoint[1]
                const midpointToCurrentZ = currentPoint[2] - midpoint[2]
                const midpointToCurrentLength = Math.sqrt(
                    midpointToCurrentX * midpointToCurrentX + midpointToCurrentY * midpointToCurrentY + midpointToCurrentZ * midpointToCurrentZ
                )
                const previousToMidpointLength = Math.sqrt(
                    previousToMidpointX * previousToMidpointX + previousToMidpointY * previousToMidpointY + previousToMidpointZ * previousToMidpointZ
                )
                angularCoefficient =
                    midpointToCurrentLength > minimumLength && previousToMidpointLength > minimumLength
                        ? TangentialDeflection.#crossLength(
                              midpointToCurrentX,
                              midpointToCurrentY,
                              midpointToCurrentZ,
                              previousToMidpointX,
                              previousToMidpointY,
                              previousToMidpointZ
                          ) /
                          (midpointToCurrentLength * previousToMidpointLength * angleMaximum)
                        : 0

                // Squared lengths overflow above about 1e154. The ratio to the limit is then NaN or infinite and does not
                // tell whether the chord is close enough. Shortening the step until the squares fit would split the curve
                // almost without end, so a limit that cannot be measured counts as just met.
                angularCoefficient = angularCoefficient < Infinity ? angularCoefficient : 1
                deflectionCoefficient = deflectionCoefficient < Infinity ? deflectionCoefficient : 1
                const coefficient = Math.max(angularCoefficient, deflectionCoefficient)
                if (shouldCheckContinuityJump && coefficient < 0.55) {
                    shouldCheckContinuityJump = false
                    step = savedStep
                    nextParameter = Math.min(currentParameter + step, lastParameter)
                    currentPoint = evaluatePoint(nextParameter)
                    continue
                }

                if (coefficient <= 1) {
                    if (Math.abs(lastParameter - nextParameter) < parameterTolerance) {
                        onWalkStep?.({
                            currentParameter,
                            candidateParameter: nextParameter,
                            midpointParameter,
                            angularCoefficient,
                            deflectionCoefficient,
                            accepted: true,
                            reason: 'finish'
                        })
                        parameters.push(lastParameter)
                        acceptedPoints.push(lastPoint)
                        morePoints = false
                        correction = false
                    } else if (coefficient >= 0.55 || tooLarge) {
                        onWalkStep?.({
                            currentParameter,
                            candidateParameter: nextParameter,
                            midpointParameter,
                            angularCoefficient,
                            deflectionCoefficient,
                            accepted: true,
                            reason: 'accept'
                        })
                        parameters.push(nextParameter)
                        acceptedPoints.push(currentPoint)
                        previousAcceptedPoint = currentPoint
                        correction = false
                        shouldCheckContinuityJump = true
                    } else if (tooSmall) {
                        onWalkStep?.({
                            currentParameter,
                            candidateParameter: nextParameter,
                            midpointParameter,
                            angularCoefficient,
                            deflectionCoefficient,
                            accepted: false,
                            reason: 'accept-too-small'
                        })
                        previousAcceptedPoint = currentPoint
                        correction = false
                    } else {
                        onWalkStep?.({
                            currentParameter,
                            candidateParameter: nextParameter,
                            midpointParameter,
                            step,
                            angularCoefficient,
                            deflectionCoefficient,
                            accepted: false,
                            reason: 'grow'
                        })
                        tooSmall = true
                        step += Math.min((nextParameter - currentParameter) * (1 - coefficient), step * TangentialDeflection.#ONE_THIRD)
                        nextParameter = Math.min(currentParameter + step, lastParameter)
                        currentPoint = evaluatePoint(nextParameter)
                    }
                } else if (coefficient >= 1.5) {
                    onWalkStep?.({
                        currentParameter,
                        candidateParameter: nextParameter,
                        midpointParameter,
                        step,
                        angularCoefficient,
                        deflectionCoefficient,
                        accepted: false,
                        reason: 'halve'
                    })
                    if (!(CircularRailSampling.pointDistance(previousAcceptedPoint, acceptedPoints[acceptedPoints.length - 1]) <= 1e-7)) {
                        parameters.push(currentParameter)
                        acceptedPoints.push(previousAcceptedPoint)
                    }
                    nextParameter = midpointParameter
                    step = nextParameter - currentParameter
                    currentPoint = midpoint
                } else {
                    onWalkStep?.({
                        currentParameter,
                        candidateParameter: nextParameter,
                        midpointParameter,
                        angularCoefficient,
                        deflectionCoefficient,
                        accepted: false,
                        reason: 'shrink'
                    })
                    step *= 0.9
                    nextParameter = currentParameter + step
                    currentPoint = evaluatePoint(nextParameter)
                    tooLarge = true
                }
            }

            step = nextParameter - currentParameter
            // The deflection may need smaller steps than the parameter can resolve.
            if (morePoints && !progress.advance(nextParameter, parameters.length)) {
                progress.finish(parameters, continuityIntervals, lastParameter)
                morePoints = false
            }
            if (morePoints) {
                if (currentParameter > firstParameter) {
                    if (deflectionCoefficient > angularCoefficient) {
                        stepState = RailCurveDerivatives.estimateLinearExtrusionCurveStep(curve, nextParameter, curvatureDeflection, minimumLength, {
                            evaluation,
                            lengthUnitScale: settings?.lengthUnitScale,
                            onStepEstimate
                        })
                        if (!stepState.notDone) {
                            step = stepState.step
                            stepComputationNotDone = false
                        }
                        if (stepComputationNotDone) {
                            step += (step - savedStep) * (step / savedStep)
                            step = Math.min(step, 1.5 * savedStep)
                            step = Math.max(step, 0.75 * savedStep)
                        }
                    } else {
                        step += (step - savedStep) * (step / savedStep)
                        step = Math.min(step, 1.5 * savedStep)
                        step = Math.max(step, 0.75 * savedStep)
                    }
                }

                if (step < parameterTolerance) {
                    step = lastParameter - nextParameter
                    if (step < parameterTolerance) {
                        parameters.push(lastParameter)
                        acceptedPoints.push(lastPoint)
                        morePoints = false
                    } else if (step * TangentialDeflection.#ONE_THIRD > parameterTolerance) {
                        step *= TangentialDeflection.#ONE_THIRD
                    }
                }

                currentParameter = nextParameter
                savedStep = step
            }
        }

        const secondToLastIndex = parameters.length - 2
        if (secondToLastIndex >= 1) {
            parameters[secondToLastIndex] = (lastParameter + parameters[secondToLastIndex - 1]) * 0.5
            acceptedPoints[secondToLastIndex] = evaluatePoint(parameters[secondToLastIndex])
        }

        TangentialDeflection.insertMinimumPointParameters(parameters, Math.max(Number(options.minimumPointCount) || 0, 0))
        if (options.refineIntervals !== false) {
            const refinementScale = evaluation ? 1 : Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
            const refinementCurve = WorkingTangentialCurve.buildOrderedCurve(curve, refinementScale)
            const refinementEvaluation =
                evaluation ??
                WorkingTangentialCurve.buildPlacedEvaluation(
                    refinementCurve,
                    settings?.supportTransform,
                    refinementScale,
                    settings?.workingSurfaceTransform
                )
            TangentialDeflection.#refineIntervals(
                parameters,
                refinementCurve,
                curvatureDeflection * refinementScale,
                angleMaximum,
                minimumLength * refinementScale,
                parameterTolerance,
                {
                    evaluation: refinementEvaluation,
                    onRefinementStep: options.onRefinementStep
                }
            )
        }

        return startParameter <= endParameter ? parameters : parameters.slice().reverse()
    }

    /**
     * Builds the parameter range produced by the linear tangential-deflection fast path.
     *
     * @param {number} firstParameter Ordered interval start.
     * @param {number} lastParameter Ordered interval end.
     * @param {number} startParameter Caller-oriented interval start.
     * @param {number} endParameter Caller-oriented interval end.
     * @param {number|undefined} minimumPointCount Requested minimum point count.
     * @returns {number[]} Minimum-expanded parameters in caller orientation.
     * @internal
     */
    static buildLinearParameterRange(
        firstParameter,
        lastParameter,
        startParameter,
        endParameter,
        minimumPointCount
    ) {
        const pointCount = Math.max(Math.floor(Number(minimumPointCount) || 0), 2)
        const delta = (lastParameter - firstParameter) / pointCount
        const parameters = [firstParameter]
        let parameter = firstParameter + delta
        for (let pointIndex = 1; pointIndex < pointCount - 1; pointIndex += 1) {
            parameters.push(parameter)
            parameter += delta
        }
        parameters.push(lastParameter)
        return startParameter <= endParameter ? parameters : parameters.reverse()
    }

    /**
     * Inserts midpoint parameters until the minimum retained point count is met.
     *
     * tangential deflection sampling performs this pass after the main walk and before the final
     * interval-deflection refinement. Model-healer retessellation uses it when problematic shared
     * edges are replayed with a denser requested point budget.
     *
     * @param {number[]} parameters Sorted parameter list updated in place.
     * @param {number} minimumPointCount Minimum point count.
     * @returns {void}
     * @internal
     */
    static insertMinimumPointParameters(parameters, minimumPointCount) {
        if ((parameters?.length ?? 0) < 2 || !Number.isFinite(minimumPointCount) || minimumPointCount <= parameters.length) {
            return
        }

        let pointCount = parameters.length
        while (pointCount < minimumPointCount) {
            // The solver completes the current alternating insertion sweep even when it reaches the requested
            // floor mid-pass. Starting from two points with a four-point minimum therefore retains five.
            for (let oneBasedIndex = 2; oneBasedIndex <= pointCount; oneBasedIndex += 2) {
                const zeroBasedIndex = oneBasedIndex - 1
                const midpointParameter = (parameters[zeroBasedIndex - 1] + parameters[zeroBasedIndex]) * 0.5
                parameters.splice(zeroBasedIndex, 0, midpointParameter)
                pointCount += 1
            }
        }
    }

    /**
     * Applies the final interval refinement pass from the tangential-deflection walk.
     *
     * Tangential deflection sampling revisits every accepted segment and inserts the parameter
     * with the highest chord deflection whenever that interval still exceeds the angular or linear
     * tolerance. Its refinement limit is ten times the accepted point count, as in
     * Adaptive curve sampling. Retained splits belong to the physical edge
     * and must be shared by every incident face.
     *
     * @param {number[]} parameters Sorted parameter list updated in place.
     * @param {object} curve B-spline curve descriptor.
     * @param {number} curvatureDeflection Linear deflection tolerance.
     * @param {number} angleMaximum Midpoint angular tolerance.
     * @param {number} minimumLength Minimum accepted segment length.
     * @param {number} parameterTolerance Parameter-space tolerance.
     * @param {{evaluation?: {evaluatePoint: (parameter: number) => number[]}, onRefinementStep?: (step: object) => void}} [options] Optional face-local evaluation helpers and diagnostics.
     * @private
     * @returns {void}
     */
    static #refineIntervals(
        parameters,
        curve,
        curvatureDeflection,
        angleMaximum,
        minimumLength,
        parameterTolerance,
        options = {}
    ) {
        const maxPointCount = Math.max(parameters.length * 10, parameters.length + 1)
        const minimumLengthSquared = minimumLength * minimumLength
        const evaluation = options.evaluation ?? null
        const evaluatePoint = evaluation?.evaluatePoint ?? ((parameter) => BsplineCurve.evaluatePoint(curve, parameter))

        for (let index = 0; index < parameters.length - 1; index += 1) {
            const firstParameter = parameters[index]
            const lastParameter = parameters[index + 1]
            if (lastParameter - firstParameter <= parameterTolerance) {
                continue
            }

            const { parameter: maximumParameter, deflection } = TangentialDeflectionMetrics.estimateCurveIntervalMaximumDeflection(curve, firstParameter, lastParameter, {
                evaluation,
                parameterTolerance,
                onRefinementStep: options.onRefinementStep
            })
            if (
                !Number.isFinite(maximumParameter) ||
                maximumParameter - firstParameter <= parameterTolerance ||
                lastParameter - maximumParameter <= parameterTolerance
            ) {
                continue
            }

            const firstPoint = evaluatePoint(firstParameter)
            const midpoint = evaluatePoint(maximumParameter)
            const lastPoint = evaluatePoint(lastParameter)
            if (
                !(PlanarGeometry.squaredDistance3D(firstPoint, midpoint) > minimumLengthSquared) ||
                !(PlanarGeometry.squaredDistance3D(lastPoint, midpoint) > minimumLengthSquared)
            ) {
                continue
            }

            const maximumAngle = TangentialDeflectionMetrics.estimateTangentialSegmentAngle(firstPoint, midpoint, lastPoint)
            // Adaptive curve sampling inserts only for a positively exceeded tolerance. With
            // overflowed probes, NaN comparisons are false; negating <= instead
            // would insert invalid nodes until the refinement budget is exhausted.
            if (!(deflection > curvatureDeflection || maximumAngle > angleMaximum)) {
                continue
            }

            // Adaptive curve sampling inserts directly after this interval's first point.
            // The parameter tolerance here is independent of deduplication across owners.
            parameters.splice(index + 1, 0, maximumParameter)
            if (parameters.length > maxPointCount) {
                break
            }

            index -= 1
        }
    }

    /**
     * Transfers curve tessellation's two distance thresholds into the coordinates of a working-unit surface.
     * @param {{minimumCurveLength?: number, workingMinimumCurveLength?: number, workingMinimumCurveLengthSource?: number}} settings Current minimum and its retained working counterpart.
     * @param {number} scale Working units per model unit.
     * @param {number} linearDeflection Unhalved edge deflection already measured in working units.
     * @returns {{linearDeflection:number,minimumCurveLength:number,lengthUnitScale:number}} Distances for raw working surface evaluation.
     */
    static workingSplitSettings(settings, scale, linearDeflection) {
        const retainedMinimum = TangentialDeflection.#workingMinimum(settings)
        return {
            linearDeflection,
            minimumCurveLength: retainedMinimum ?? (Number(settings?.minimumCurveLength) || 0) * scale,
            lengthUnitScale: 1
        }
    }

    /**
     * Reads the transferred minimum when it still corresponds to the active model-unit edge budget.
     * @param {{minimumCurveLength?: number, workingMinimumCurveLength?: number, workingMinimumCurveLengthSource?: number}} settings Source minimum and its registered working value.
     * @returns {number|null} Minimum in working units, or null after a budget override.
     */
    static #workingMinimum(settings) {
        const minimum = Number(settings?.workingMinimumCurveLength)
        return Number.isFinite(minimum) && Number(settings?.workingMinimumCurveLengthSource) === Number(settings?.minimumCurveLength)
            ? minimum
            : null
    }

    /**
     * Splits a curve-on-surface parameter chain by testing the surface deviation at each midpoint.
     *
     * @param {number[]} parameters Ordered curve parameters in edge orientation.
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{linearDeflection: number, minimumCurveLength?: number, lengthUnitScale?: number, workingLengthScale?: number,
     *     workingLinearDeflection?: number, workingDeflectionSource?: number, workingMinimumCurveLength?: number,
     *     workingMinimumCurveLengthSource?: number}} settings Edge distances and transfer scale for these surface coordinates.
     * @param {{evaluation?: {evaluateParameters?: (parameter: number) => number[], evaluateUv: (parameter: number) => number[]}, initialNodeCount?: number, onSegmentEvaluation?: (trace: object) => void}} [options] Face-local evaluators and the original shared discretization size.
     * @returns {number[]} Sorted parameter list with any retained midpoint splits.
     * @internal
     */
    static splitCurveOnSurfaceParametersByDeflection2d(parameters, curve, surface, settings, options = {}) {
        if (parameters.length < 2) {
            return parameters.slice()
        }

        // Curve tessellation setup clamps the halved edge deflection to linear tolerance
        // in transferred coordinates before circular sampling and segment subdivision.
        const workingScale = Number(settings?.workingLengthScale ?? settings?.lengthUnitScale) || 1
        // Use the same placed edge budget for initial sampling and segment subdivision.
        // A document bounding-box estimate may differ from the retained working budget.
        const edgeDeflection =
            Number.isFinite(Number(settings?.workingLinearDeflection)) &&
            Number(settings?.workingDeflectionSource) === Number(settings?.linearDeflection)
                ? Number(settings.workingLinearDeflection) / workingScale
                : Number(settings?.linearDeflection) || 0
        const linearDeflection = Math.max(edgeDeflection * 0.5, 1e-7 / workingScale)
        const squareEdgeDeflection = linearDeflection * linearDeflection
        // Stop subdividing at the greater of the minimum mesh size
        // and the precise edge deflection. Working and model surfaces must use the same units.
        const retainedMinimum = TangentialDeflection.#workingMinimum(settings)
        const minimum = retainedMinimum === null ? Number(settings?.minimumCurveLength) || 0 : retainedMinimum / workingScale
        const squareMinSize = Math.max(squareEdgeDeflection, minimum * minimum)
        const descending = parameters[0] > parameters[parameters.length - 1]
        const splitParameters = descending ? parameters.slice().reverse() : parameters.slice()

        // Save the node count before visiting any owner. Each later pcurve
        // snapshots only that prefix of the evolving, already-refined discretization.
        const initialNodeCount = Number.isInteger(options.initialNodeCount) ? Math.max(0, options.initialNodeCount) : splitParameters.length
        const intervalParameters = splitParameters.slice(0, initialNodeCount)
        // Adjacent intervals and both halves of a split share one station. Neither
        // the pcurve nor the surface stores evaluation history, so reuse the first result.
        let first = TangentialDeflection.#createStation(intervalParameters[0])
        for (let index = 1; index < intervalParameters.length; index += 1) {
            const last = TangentialDeflection.#createStation(intervalParameters[index])
            TangentialDeflection.#splitCurveOnSurfaceSegmentByDeflection2d(
                splitParameters,
                curve,
                surface,
                first,
                last,
                squareEdgeDeflection,
                squareMinSize,
                1,
                options
            )
            first = last
        }

        return descending ? splitParameters.reverse() : splitParameters
    }

    /**
     * Measures `|a x b|` for two vectors given as scalar components, exactly as
     * `TangentialDeflectionMetrics.vectorLength(Vector3.cross(a, b))` without the cross-product array.
     * @param {number} ax X component of the left vector.
     * @param {number} ay Y component of the left vector.
     * @param {number} az Z component of the left vector.
     * @param {number} bx X component of the right vector.
     * @param {number} by Y component of the right vector.
     * @param {number} bz Z component of the right vector.
     * @returns {number} Euclidean length of the cross product.
     * @private
     */
    static #crossLength(ax, ay, az, bx, by, bz) {
        const x = ay * bz - az * by
        const y = az * bx - ax * bz
        const z = ax * by - ay * bx
        return Math.sqrt(x * x + y * y + z * z)
    }

    /**
     * Creates a segment endpoint whose surface position is evaluated on first use.
     * @param {number} parameter Curve parameter.
     * @returns {{parameter: number, uv: number[]|null, point: number[]|null}} Station without coordinates.
     * @private
     */
    static #createStation(parameter) {
        return { parameter, uv: null, point: null }
    }

    /**
     * Recursively splits one curve-on-surface segment when the midpoint surface chord exceeds the edge deflection.
     *
     * @param {number[]} parameters Sorted parameter list being updated in place.
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{parameter: number, uv: number[]|null, point: number[]|null}} first Segment start; receives its coordinates on first use.
     * @param {{parameter: number, uv: number[]|null, point: number[]|null}} last Segment end; receives its coordinates on first use.
     * @param {number} squareEdgeDeflection Squared midpoint deflection tolerance.
     * @param {number} squareMinSize Squared minimum segment size.
     * @param {number} depth Current recursion depth.
     * @param {{evaluation?: {evaluateParameters?: (parameter: number) => number[], evaluateUv: (parameter: number) => number[]}, onSegmentEvaluation?: (trace: object) => void}} [options] Optional face-local evaluation helpers.
     * @private
     * @returns {void}
     */
    static #splitCurveOnSurfaceSegmentByDeflection2d(
        parameters,
        curve,
        surface,
        first,
        last,
        squareEdgeDeflection,
        squareMinSize,
        depth,
        options = {}
    ) {
        const firstParameter = first.parameter
        const lastParameter = last.parameter
        if (depth > 10 || Math.abs(lastParameter - firstParameter) < 2e-9) {
            return
        }
        if (options.onSegmentEvaluation) {
            // The callback receives the live UV pairs and may edit them, so observed segments share none.
            first = TangentialDeflection.#createStation(firstParameter)
            last = TangentialDeflection.#createStation(lastParameter)
        }

        const evaluation = options.evaluation ?? null
        const pcurve = evaluation?.pcurve
        if (
            pcurve?.type === 'bspline_curve' &&
            Array.isArray(pcurve.domain) &&
            (pcurve.domain[0] - firstParameter > 1e-9 || lastParameter - pcurve.domain[1] > 1e-9)
        ) {
            // Segment subdivision does not extrapolate a bounded stored
            // pcurve beyond its own lower parameter bound/upper parameter bound interval.
            return
        }
        // segment subdivision receives the raw 2D curve, not the
        // 2D curve evaluator used by the main curve-on-surface evaluator.
        const evaluateUv =
            evaluation?.evaluateParameters ??
            evaluation?.evaluateUv ??
            ((parameter) => AnalyticGeometry.projectToSurface(surface, BsplineCurve.evaluatePoint(curve, parameter)))
        // Stored pcurve coefficients already select the periodic branch.
        // Segment subdivision averages those raw UVs without selecting a shorter arc.
        const firstUv = (first.uv ??= evaluateUv(firstParameter))
        const lastUv = (last.uv ??= evaluateUv(lastParameter))
        // Evaluate the surface position directly when subdividing a segment.
        // A retained pcurve can leave the natural spline domain; clipping that
        // continuation changes both midpoint deflection and the shared polygon.
        const unclamped = TangentialDeflection.#UNCLAMPED_SURFACE_VALUE
        const firstPoint = (first.point ??= AnalyticGeometry.evaluateSurfacePosition(surface, firstUv, unclamped))
        const lastPoint = (last.point ??= AnalyticGeometry.evaluateSurfacePosition(surface, lastUv, unclamped))
        const squareEndpointDistance = PlanarGeometry.squaredDistance3D(firstPoint, lastPoint)
        options?.onSegmentEvaluation?.({
            stage: 'endpoints',
            firstParameter,
            lastParameter,
            firstUv,
            lastUv,
            squareEndpointDistance,
            squareMinSize
        })
        if (squareEndpointDistance < squareMinSize) {
            return
        }

        const midpointUv = TangentialDeflection.#midpointUv
        midpointUv[0] = (firstUv[0] + lastUv[0]) * 0.5
        midpointUv[1] = (firstUv[1] + lastUv[1]) * 0.5
        const midpointSurfacePoint = AnalyticGeometry.evaluateSurfacePosition(surface, midpointUv, unclamped)
        // The coordinate triple chord and midpoint offsets are evaluated component-wise in scalars. Every
        // component sees the same binary64 operations, in the same order, as the vector form.
        const firstToMidpointX = midpointSurfacePoint[0] - firstPoint[0]
        const firstToMidpointY = midpointSurfacePoint[1] - firstPoint[1]
        const firstToMidpointZ = midpointSurfacePoint[2] - firstPoint[2]
        if (PlanarGeometry.squaredDistance3D(midpointSurfacePoint, firstPoint) < squareMinSize) {
            return
        }

        const chordX = lastPoint[0] - firstPoint[0]
        const chordY = lastPoint[1] - firstPoint[1]
        const chordZ = lastPoint[2] - firstPoint[2]
        const chordLength = Math.sqrt(chordX * chordX + chordY * chordY + chordZ * chordZ)
        if (chordLength < 1e-9) {
            return
        }

        const chordDirectionX = chordX / chordLength
        const chordDirectionY = chordY / chordLength
        const chordDirectionZ = chordZ / chordLength
        const projectedLength = firstToMidpointX * chordDirectionX + firstToMidpointY * chordDirectionY + firstToMidpointZ * chordDirectionZ
        const distanceX = firstToMidpointX - chordDirectionX * projectedLength
        const distanceY = firstToMidpointY - chordDirectionY * projectedLength
        const distanceZ = firstToMidpointZ - chordDirectionZ * projectedLength
        const squareMidpointDeflection = distanceX * distanceX + distanceY * distanceY + distanceZ * distanceZ
        options?.onSegmentEvaluation?.({
            stage: 'midpoint',
            firstParameter,
            lastParameter,
            firstUv,
            lastUv,
            midpointUv: [(firstUv[0] + lastUv[0]) * 0.5, (firstUv[1] + lastUv[1]) * 0.5],
            squareMidpointDeflection,
            squareEdgeDeflection
        })
        if (squareMidpointDeflection < squareEdgeDeflection) {
            return
        }

        const midpointParameter = (firstParameter + lastParameter) * 0.5
        RailCurveDerivatives.insertSortedNumericParameter(parameters, midpointParameter)
        const middle = TangentialDeflection.#createStation(midpointParameter)
        TangentialDeflection.#splitCurveOnSurfaceSegmentByDeflection2d(
            parameters,
            curve,
            surface,
            first,
            middle,
            squareEdgeDeflection,
            squareMinSize,
            depth + 1,
            options
        )
        TangentialDeflection.#splitCurveOnSurfaceSegmentByDeflection2d(
            parameters,
            curve,
            surface,
            middle,
            last,
            squareEdgeDeflection,
            squareMinSize,
            depth + 1,
            options
        )
    }
}
