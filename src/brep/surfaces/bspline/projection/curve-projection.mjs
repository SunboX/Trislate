import { createPrivateProjectionDerivatives } from '../curves/private-projection-derivatives.mjs'
import { createPrivateBsplineCurvePointEvaluator } from '../curves/private-curve-point-evaluator.mjs'
import { AdaptorCurveProjection } from '../../../curves/adaptor-curve-projection.mjs'
import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { solveBracketedFunctionRoot } from '../../../numeric/bracketed-function-root.mjs'

/** Projects points onto bounded B-spline curves. */
export class BsplineCurveProjection {
    // Each synchronous evaluation consumes the packed position, tangent and second derivative before the next write.
    static #derivativeScratch = new Float64Array(9)
    /**
     * Refines a closest-point candidate by sampling the curve and solving for a stationary distance.
     *
     * Accept the global minimum immediately if it lies within the requested 3D precision.
     * Otherwise sample 25 segments. If the nearest sample still lies outside tolerance,
     * use it to seed a local Newton solve, using the same numeric precision for parameter steps.
     * If that solve fails to improve the global distance, narrow the interval up to four more times.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number[]} point Fixed projection point.
     * @param {{parameter: number, point: number[]|null, residual: number, distance: number}|null} extremaProjection
     * Closest global extremum.
     * @param {number[]} curveBounds Resolution-extended curve bounds.
     * @param {number} precision Requested 3D projection precision.
     * @param {object|null} [privateInput=null] Active lifetime of an internally extracted iso curve, or null for ordinary evaluation.
     * @returns {{parameter: number, point: number[]|null, residual: number, distance: number}|null}
     * Retained projection with squared distance, or null if unavailable.
     * @internal
     */
    static resolveGeometricCurveProjection(curve, point, extremaProjection, curveBounds, precision, privateInput = null) {
        const adaptorCache = { span: null }
        const value = BsplineCurveProjection.#createPointEvaluator(curve, curveBounds, privateInput, adaptorCache)
        const derivatives = createPrivateProjectionDerivatives(curve, curveBounds, adaptorCache, privateInput)
        const adaptor = {
            point: value,
            /**
             * Publishes the residual paired with the retained sample.
             * @param {number} parameter B-spline parameter in the curve's knot domain or its allowed extension.
             * @returns {number|undefined} Residual, or undefined when unavailable.
             */
            sampleResidual: (parameter) => BsplineCurveProjection.evaluateCurveProjectionRootState(curve, point, parameter, curveBounds)?.residual,
            /**
             * Refines a sampled seed inside the narrowed interval.
             * @param {number} seed Curve parameter of the nearest sample.
             * @param {number[]} bounds Limits of the neighboring sample interval.
             * @returns {{parameter: number, point: number[]|null, residual: number, distance: number}|null}
             * Local extremum, or null on failure.
             */
            locate: (seed, bounds) => BsplineCurveProjection.solveGeometricCurveLocalRoot(curve, point, seed, bounds, precision, curveBounds, adaptorCache, derivatives)
        }

        const sampleSegments = BsplineCurve.createSegmentSampler(curve, curveBounds, adaptorCache, privateInput, value)
        return AdaptorCurveProjection.refineGeometricProjection(point, extremaProjection, curveBounds, precision, adaptor, sampleSegments)
    }

    /**
     * Locates a stationary point of the distance function with a bounded one-dimensional Newton solve.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number[]} point Fixed projection point.
     * @param {number} seedParameter Closest sampled curve parameter.
     * @param {number[]} bounds Local search bounds.
     * @param {number} tolerance Parameter-step tolerance.
     * @param {number[]} adaptorBounds Full parameter range of the curve evaluator.
     * @param {object|null} [sharedAdaptorCache=null] Knot span shared with the sampling pass, or null for a fresh cache.
     * @param {import('../curves/types.mjs').ProjectionDerivativeAdaptor|null} [evaluate=null]
     * Private derivative adaptor for this projection, or null for ordinary evaluation.
     * @returns {{parameter: number, point: number[]|null, residual: number, distance: number}|null} Local stationary-distance projection.
     * @internal
     */
    static solveGeometricCurveLocalRoot(curve, point, seedParameter, bounds, tolerance, adaptorBounds, sharedAdaptorCache = null, evaluate = null) {
        // Start in the twice continuously differentiable interval containing the seed.
        // Limiting each Newton step to one quarter of that interval affects the final
        // rounding even when an unrestricted solve would converge to the same point.
        const attempts = BsplineCurveProjection.resolveCurveC2ProjectionAttempts(curve, seedParameter, bounds, adaptorBounds)
        const adaptorCache = sharedAdaptorCache ?? { span: null }
        /**
         * Projects the offset from the target onto the unit tangent.
         * @param {number} parameter B-spline parameter in the curve's knot domain or its allowed extension.
         * @returns {number} Signed tangential offset, or NaN for a singular tangent.
         */
        const value = (parameter) => BsplineCurveProjection.#evaluateLocalCurveProjectionValue(curve, point, parameter, adaptorBounds, true, adaptorCache, evaluate)
        /**
         * Evaluates the point and first two derivatives for the Newton correction.
         * @param {number} parameter B-spline parameter in the curve's knot domain or its allowed extension.
         * @returns {{point: number[], tangent: number[], secondDerivative: number[], residual: number, derivative: number}|null}
         * Root state, or null for missing derivatives or a singular tangent.
         */
        const stateAt = (parameter) => BsplineCurveProjection.evaluateCurveProjectionRootState(curve, point, parameter, adaptorBounds, adaptorCache, evaluate)
        return AdaptorCurveProjection.locateCurveExtremum(attempts, tolerance, {
            value,
            /**
             * Compares raw slopes on neighboring continuity intervals.
             * @param {number} parameter B-spline parameter in the curve's knot domain or its allowed extension.
             * @returns {number} Dot product of the offset and unscaled tangent.
             */
            slope: (parameter) => BsplineCurveProjection.#evaluateLocalCurveProjectionValue(curve, point, parameter, adaptorBounds, false, adaptorCache, evaluate),
            /**
             * Evaluates the signed tangential offset and its derivative with respect to the curve parameter.
             * @param {number} parameter B-spline parameter in the curve's knot domain or its allowed extension.
             * @returns {{value: number, derivative: number}|null}
             * Newton function and slope, or null when the tangent or residual is invalid.
             */
            values(parameter) {
                const packed =
                    evaluate === null
                        ? undefined
                        : BsplineCurveProjection.#writeLocalCurveProjectionValues(point, parameter, evaluate)
                if (packed !== undefined) {
                    return packed
                }
                // On a shared polynomial span, evaluating through second order gives the same
                // point and tangent as a first-order evaluation, including their rounding.
                if (evaluate?.sharesPolynomialDerivatives(parameter)) {
                    const state = stateAt(parameter)
                    return state && Number.isFinite(state.residual) ? { value: state.residual, derivative: state.derivative } : null
                }
                const residual = value(parameter)
                const state = stateAt(parameter)
                if (!state || !Number.isFinite(residual)) {
                    return null
                }
                const speed = Math.sqrt(Vector3.dot(state.tangent, state.tangent))
                const derivative = speed + Vector3.dot(Vector3.subtract(state.point, point), state.secondDerivative) / speed -
                    (residual * Vector3.dot(state.tangent, state.secondDerivative)) / (speed * speed)
                return { value: residual, derivative }
            },
            /**
             * At a boundary, take the point from the first-order evaluation. At a root, use the point from the second-order evaluation.
             * @param {number} parameter B-spline parameter in the curve's knot domain or its allowed extension.
             * @param {boolean} boundary Whether the solution comes from an interval boundary.
             * @returns {{parameter: number, point: number[], residual: number, distance: number}|null}
             * Projection with squared distance, or null without a valid root state.
             */
            result(parameter, boundary) {
                const state = stateAt(parameter)
                const projected = boundary
                    ? (evaluate ? evaluate.read(parameter, 1) : BsplineCurve.evaluateDerivatives(curve, parameter, 1, { clampParameter: false, adaptorBounds, adaptorCache }))[0]
                    : state?.point
                const residual = boundary ? state?.residual : value(parameter)
                return state ? { parameter, point: projected, residual, distance: GeometryMath.pointDistanceSquared(point, projected) } : null
            }
        })
    }

    /**
     * Orders the intervals on which the B-spline has two continuous derivatives.
     *
     * Try the interval containing the seed first. If it yields no acceptable root,
     * alternate right and left at increasing distances, starting each neighboring
     * solve at the midpoint of its interval.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} seedParameter Initial curve parameter.
     * @param {number[]} curveBounds Allowed local search bounds.
     * @param {number[]} [adaptorBounds=curveBounds] Complete parameter range of the evaluator.
     * @returns {{seed: number, bounds: number[]}[]} Ordered local root attempts.
     * @internal
     */
    static resolveCurveC2ProjectionAttempts(curve, seedParameter, curveBounds, adaptorBounds = curveBounds) {
        const domain = adaptorBounds ?? curveBounds
        const adaptorLower = Math.min(domain[0], domain[1])
        const adaptorUpper = Math.max(domain[0], domain[1])
        const splitParameters = [adaptorLower]
        const knots = curve.knotVector ?? []
        const degree = Math.max(0, Number(curve.degree) || 0)
        const naturalFirst = knots[degree]
        const naturalLast = knots[knots.length - degree - 1]

        for (let knotIndex = 0; knotIndex < knots.length;) {
            const knot = knots[knotIndex]
            let nextKnotIndex = knotIndex + 1
            while (nextKnotIndex < knots.length && knots[nextKnotIndex] === knot) {
                nextKnotIndex += 1
            }
            const multiplicity = nextKnotIndex - knotIndex
            // A nonperiodic spline extrapolates its two outer spans past the natural endpoints.
            // Only interior knots with continuity below C2 split that extended domain.
            const interiorKnot = curve.periodic === true || (knot > naturalFirst && knot < naturalLast)
            if (knot > adaptorLower && knot < adaptorUpper && interiorKnot && degree - multiplicity < 2) {
                splitParameters.push(knot)
            }
            knotIndex = nextKnotIndex
        }
        splitParameters.push(adaptorUpper)

        return AdaptorCurveProjection.c2ProjectionAttempts(splitParameters, seedParameter, curveBounds)
    }

    /**
     * Finds the nearest stationary minimum or coincident sample across the knot spans of the search interval.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number[]} point Fixed 3D point.
     * @param {number} seedParameter Starting parameter supplied by the caller. The full span search ignores this seed.
     * @param {number[]} intervalBounds Lower and upper search limits, in either order.
     * @param {number} parameterTolerance Parameter-step convergence tolerance.
     * @param {boolean} debug Whether to log brackets and refined roots.
     * @param {number} attemptIndex Index of this interval in the diagnostic trace.
     * @param {number[]|null} [adaptorBounds=null] Full curve bounds for evaluation, or null for the natural domain.
     * @param {object|null} [privateInput=null] Lifetime of a private extracted curve, or null for an ordinary adaptor.
     * @returns {{parameter: number, point: number[]|null, residual: number, distance: number}|null} Closest retained extremum, or none.
     * @internal
     */
    static solveCurveProjectionRoot(
        curve,
        point,
        seedParameter,
        intervalBounds,
        parameterTolerance,
        debug,
        attemptIndex,
        adaptorBounds = null,
        privateInput = null
    ) {
        const lowerBound = Math.min(intervalBounds[0], intervalBounds[1])
        const upperBound = Math.max(intervalBounds[0], intervalBounds[1])
        const computedResolution = BsplineCurveProjection.resolveCurveParameterResolution(curve, 1e-7)
        const effectiveTolerance = computedResolution > 0 ? computedResolution : parameterTolerance
        const uniqueSpanBounds = [lowerBound]
        const naturalFirst = curve.knotVector[curve.degree]
        const naturalLast = curve.knotVector[curve.knotVector.length - curve.degree - 1]
        for (const knot of curve.knotVector ?? []) {
            // Extend the outer knot spans up to the evaluation bounds. The natural endpoints
            // stay within those spans when the search extends beyond the knot domain.
            if (
                knot > lowerBound &&
                knot < upperBound &&
                knot > naturalFirst &&
                knot < naturalLast &&
                knot !== uniqueSpanBounds[uniqueSpanBounds.length - 1]
            ) {
                uniqueSpanBounds.push(knot)
            }
        }
        uniqueSpanBounds.push(upperBound)

        const value = BsplineCurveProjection.#createPointEvaluator(curve, adaptorBounds, privateInput)
        const evaluate = debug ? null : createPrivateProjectionDerivatives(curve, adaptorBounds, null, privateInput)
        const outerSamples = []
        const outerSampleCount = Math.max(2, (Number(curve.degree) || 0) + 1)
        for (let spanIndex = 0; spanIndex < uniqueSpanBounds.length - 1; spanIndex += 1) {
            const spanStart = uniqueSpanBounds[spanIndex]
            const spanEnd = uniqueSpanBounds[spanIndex + 1]
            const spanStep = (spanEnd - spanStart) / outerSampleCount
            for (let sampleIndex = 0; sampleIndex < outerSampleCount; sampleIndex += 1) {
                const parameter = spanStart + spanStep * sampleIndex
                // The coarse distance grid needs positions only. Derivatives enter during root refinement.
                const sampledPoint = value(parameter)
                outerSamples.push({ parameter, point: sampledPoint, distance: GeometryMath.pointDistanceSquared(point, sampledPoint) })
            }
        }
        outerSamples.push({
            parameter: upperBound,
            distance: GeometryMath.pointDistanceSquared(point, value(upperBound))
        })

        const rootSearchBounds = []
        for (let sampleIndex = 1; sampleIndex < outerSamples.length - 1; sampleIndex += 1) {
            const previousDistance = outerSamples[sampleIndex - 1].distance
            const distance = outerSamples[sampleIndex].distance
            const nextDistance = outerSamples[sampleIndex + 1].distance
            if (distance <= 1e-7 * 1e-7) {
                // Record a coincident sample before refining its surrounding bracket. A later
                // root within the parameter tolerance must preserve the sampled coordinate.
                rootSearchBounds.push({ sampleParameter: outerSamples[sampleIndex].parameter, samplePoint: outerSamples[sampleIndex].point })
            }
            if ((distance >= previousDistance && distance >= nextDistance) || (distance <= previousDistance && distance <= nextDistance)) {
                rootSearchBounds.push([outerSamples[sampleIndex - 1].parameter, outerSamples[sampleIndex + 1].parameter])
            }
        }
        const firstSample = outerSamples[0]
        const secondSample = outerSamples[1]
        if (BsplineCurveProjection.#shouldSearchBsplineCurveEndpointInterval(curve, adaptorBounds, firstSample, secondSample, point, 0, evaluate)) {
            rootSearchBounds.push([firstSample.parameter, secondSample.parameter])
        }
        const penultimateSample = outerSamples[outerSamples.length - 2]
        const lastSample = outerSamples[outerSamples.length - 1]
        if (BsplineCurveProjection.#shouldSearchBsplineCurveEndpointInterval(curve, adaptorBounds, penultimateSample, lastSample, point, 1, evaluate)) {
            rootSearchBounds.push([penultimateSample.parameter, lastSample.parameter])
        }
        if (rootSearchBounds.length === 0) {
            rootSearchBounds.push([lowerBound, upperBound])
        }

        const bracketedRoots = []
        for (const searchBounds of rootSearchBounds) {
            if (Number.isFinite(searchBounds.sampleParameter)) {
                bracketedRoots.push({ parameter: searchBounds.sampleParameter, isSample: true, point: searchBounds.samplePoint })
                continue
            }
            for (const parameter of BsplineCurveProjection.collectMathFunctionRoots(
                curve,
                point,
                searchBounds,
                effectiveTolerance,
                debug,
                attemptIndex,
                adaptorBounds,
                evaluate
            )) {
                if (!bracketedRoots.some((candidate) => Math.abs(candidate.parameter - parameter) <= effectiveTolerance)) {
                    bracketedRoots.push({ parameter, isSample: false })
                }
            }
        }

        let bestRoot = null
        for (const { parameter: rootParameter, isSample, point: samplePoint } of bracketedRoots) {
            const state = BsplineCurveProjection.evaluateCurveProjectionRootState(curve, point, rootParameter, adaptorBounds, null, evaluate)
            if (!state || (!isSample && !(state.derivative > 0))) {
                continue
            }
            const projectedPoint = samplePoint ?? state.point
            const distance = GeometryMath.pointDistanceSquared(point, projectedPoint)
            if (!bestRoot || distance < bestRoot.distance) {
                bestRoot = {
                    parameter: rootParameter,
                    point: projectedPoint,
                    residual: state.residual,
                    distance
                }
            }
        }
        // Return null when the search found no minimum. This lets the caller try segment
        // sampling and a local solve without treating a clamped iterate as a stationary point.
        return bestRoot
    }

    /**
     * Reuses the current span polynomial during a synchronous projection sweep.
     * Segment sampling shares its span with the local solve. The global distance grid
     * tracks its span independently of the root evaluations.
     * @param {object} curve B-spline curve presented to the projector.
     * @param {number[]|null} bounds Exact trim endpoints, or null for the natural domain.
     * @param {object|null} privateInput Proven lifetime of an internally extracted curve.
     * @param {{span: number|null}|null} [cache=null] Optional knot span shared with the local solver.
     * @returns {function(number): number[]} Evaluator returning a newly owned Cartesian point.
     */
    static #createPointEvaluator(curve, bounds, privateInput, cache = null) {
        /**
         * Evaluates a trim endpoint on its adjacent span and other parameters on their containing span.
         * @param {number} parameter B-spline parameter in the curve's knot domain or its allowed extension.
         * @returns {number[]} Cartesian point.
         */
        const ordinary = (parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, bounds, null, cache)
        return createPrivateBsplineCurvePointEvaluator(curve, privateInput, ordinary, bounds, cache) ?? ordinary
    }

    /**
     * Brackets sign changes of the distance residual and includes exact sample roots and near-zero endpoints.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number[]} point Fixed 3D point.
     * @param {number[]} bounds Root-search interval.
     * @param {number} tolerance Parameter-step tolerance.
     * @param {boolean} debug Whether to log brackets and refined roots.
     * @param {number} attemptIndex Index of this interval in the diagnostic trace.
     * @param {number[]|null} [adaptorBounds=null] Full curve bounds for evaluation, or null for the natural domain.
     * @param {import('../curves/types.mjs').ProjectionDerivativeAdaptor|null} [evaluate=null]
     * Private derivative adaptor for this projection, or null for ordinary evaluation.
     * @returns {number[]} Bracketed roots.
     * @internal
     */
    static collectMathFunctionRoots(curve, point, bounds, tolerance, debug, attemptIndex, adaptorBounds = null, evaluate = null) {
        const lowerBound = Math.min(bounds[0], bounds[1])
        const upperBound = Math.max(bounds[0], bounds[1])
        const deltaMagnitude = Math.abs(lowerBound) + Math.abs(upperBound)
        const computedMinimumStep = 1e-10 * deltaMagnitude
        const effectiveTolerance = Math.max(tolerance, computedMinimumStep)
        // Double the degree-based interval count for bracketing, with at least 20 intervals for low degrees.
        const sampleCount = Math.max(20, 2 * (curve.degree + 1))
        const sampleStep = (upperBound - lowerBound) / sampleCount
        const samples = []
        let sampleParameter = lowerBound
        for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex += 1, sampleParameter += sampleStep) {
            if (sampleParameter > upperBound) {
                sampleParameter = upperBound
            }
            // A position and tangent suffice to bracket roots. Defer second derivatives until refinement.
            const residual = BsplineCurveProjection.#evaluateLocalCurveProjectionValue(curve, point, sampleParameter, adaptorBounds, true, null, evaluate)
            samples.push({ parameter: sampleParameter, residual })
        }

        const roots = []
        /**
         * Appends a root only if it differs from all retained parameters by more than the minimum step.
         *
         * @param {number} root Root parameter candidate.
         * @returns {void}
         */
        const appendRoot = (root) => {
            if (!roots.some((existingRoot) => Math.abs(existingRoot - root) <= computedMinimumStep)) {
                roots.push(root)
            }
        }
        for (let sampleIndex = 0; sampleIndex < samples.length - 1; sampleIndex += 1) {
            const first = samples[sampleIndex]
            const second = samples[sampleIndex + 1]
            const firstResidual = first.residual
            const secondResidual = second.residual
            if (!Number.isFinite(firstResidual) || !Number.isFinite(secondResidual)) {
                continue
            }
            if (firstResidual === 0) {
                appendRoot(first.parameter)
                continue
            }
            if (firstResidual * secondResidual < 0) {
                const root = BsplineCurveProjection.#solveMathFunctionRootsBracket(
                    curve,
                    point,
                    first.parameter,
                    firstResidual,
                    second.parameter,
                    secondResidual,
                    effectiveTolerance,
                    adaptorBounds,
                    evaluate
                )
                if (debug) {
                    const rootState = BsplineCurveProjection.evaluateCurveProjectionRootState(curve, point, root, adaptorBounds, null, evaluate)
                    console.log(
                        'CURVE_ROOT',
                        JSON.stringify({
                            attemptIndex,
                            firstParameter: first.parameter,
                            firstResidual,
                            secondParameter: second.parameter,
                            secondResidual,
                            tolerance: effectiveTolerance,
                            root,
                            rootResidual: rootState?.residual,
                            rootDerivative: rootState?.derivative
                        })
                    )
                }
                appendRoot(root)
            }
        }
        const firstSample = samples[0]
        const finalSample = samples[samples.length - 1]
        if (Math.abs(firstSample?.residual ?? Infinity) <= 1e-10) {
            appendRoot(lowerBound)
        }
        if (Math.abs(finalSample?.residual ?? Infinity) <= 1e-10) {
            // Test the last sample's residual but store the exact upper limit. Repeated
            // additions of the step can finish slightly short of that parameter.
            appendRoot(upperBound)
        }
        return roots
    }

    /**
     * Computes the offset along the unit tangent and its derivative with respect to the curve parameter.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number[]} point Fixed 3D point.
     * @param {number} parameter Curve parameter.
     * @param {number[]|null} [adaptorBounds=null] Full curve bounds for evaluation, or null for the natural domain.
     * @param {object|null} [adaptorCache=null] Cached knot span shared by successive evaluations.
     * @param {import('../curves/types.mjs').ProjectionDerivativeAdaptor|null} [evaluate=null]
     * Private derivative adaptor for this projection, or null for ordinary evaluation.
     * @returns {{point: number[], tangent: number[], secondDerivative: number[], residual: number, derivative: number}|null} Root state.
     * @internal
     */
    static evaluateCurveProjectionRootState(curve, point, parameter, adaptorBounds = null, adaptorCache = null, evaluate = null) {
        const derivatives = evaluate
            ? evaluate.read(parameter, 2)
            : BsplineCurve.evaluateDerivatives(curve, parameter, 2, { clampParameter: false, adaptorBounds, adaptorCache })
        const curvePoint = derivatives[0]
        const tangent = derivatives[1]
        const secondDerivative = derivatives[2]
        if (!curvePoint || !tangent || !secondDerivative) {
            return null
        }

        // Keep the target-to-curve offset in scalars, accumulating dot products in X, Y, Z order.
        const offsetX = curvePoint[0] - point[0]
        const offsetY = curvePoint[1] - point[1]
        const offsetZ = curvePoint[2] - point[2]
        const tangentLength = Math.sqrt(Vector3.dot(tangent, tangent))
        if (!Number.isFinite(tangentLength) || tangentLength <= 1e-20) {
            return null
        }
        const residual = (offsetX * tangent[0] + offsetY * tangent[1] + offsetZ * tangent[2]) / tangentLength
        const derivative =
            tangentLength +
            (offsetX * secondDerivative[0] + offsetY * secondDerivative[1] + offsetZ * secondDerivative[2]) / tangentLength -
            (residual * Vector3.dot(tangent, secondDerivative)) / (tangentLength * tangentLength)
        return { point: curvePoint, tangent, secondDerivative, residual, derivative }
    }

    /**
     * Converts a spatial tolerance to a parameter tolerance using an upper bound on the curve's speed.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} tolerance3d Requested 3D tolerance.
     * @returns {number} Conservative parameter tolerance.
     * @internal
     */
    static resolveCurveParameterResolution(curve, tolerance3d) {
        const poles = curve?.controlPoints ?? []
        const poleCount = poles.length
        const degree = Math.max(0, Number(curve?.degree) || 0)
        const knotVector = curve?.knotVector ?? []
        const unperiodizedPoleCount = knotVector.length - degree - 1
        if (poleCount === 0 || degree === 0 || unperiodizedPoleCount <= 1) {
            return 0
        }

        let maximumDerivative = 0
        // A constant weight cancels in Cartesian space. Treat adjacent differences up to
        // the smallest positive normal double as zero when selecting the derivative bound.
        const rational = curve.weights?.some(
            (weight, index) => index > 0 && Math.abs(weight - curve.weights[index - 1]) > 2.2250738585072014e-308
        )
        if (rational) {
            let minimumWeight = curve.weights[0] ?? 1
            for (let poleIndex = 1; poleIndex < poleCount; poleIndex += 1) {
                minimumWeight = Math.min(minimumWeight, curve.weights[poleIndex] ?? 1)
            }
            if (!(minimumWeight > 0)) {
                return 0
            }

            const degreePlusOne = degree + 1
            const doubleDegreePlusOne = (degree << 1) + 1
            for (let poleIndex = 1; poleIndex < unperiodizedPoleCount; poleIndex += 1) {
                const currentIndex = poleIndex % poleCount
                const previousIndex = (poleIndex - 1) % poleCount
                const currentPole = poles[currentIndex]
                const previousPole = poles[previousIndex]
                const currentWeight = curve.weights[currentIndex] ?? 1
                const previousWeight = curve.weights[previousIndex] ?? 1
                const knotDelta = knotVector[poleIndex + degree] - knotVector[poleIndex]
                if (knotDelta === 0) {
                    continue
                }
                const inverseKnotDelta = 1 / knotDelta
                const lower = Math.max(poleIndex - degreePlusOne, 0)
                const upper = Math.min(doubleDegreePlusOne + poleIndex, unperiodizedPoleCount)
                for (let supportIndex = lower; supportIndex < upper; supportIndex += 1) {
                    const supportPole = poles[supportIndex % poleCount]
                    let value = 0
                    for (let axis = 0; axis < 3; axis += 1) {
                        value += Math.abs(
                            (supportPole[axis] - currentPole[axis]) * currentWeight - (supportPole[axis] - previousPole[axis]) * previousWeight
                        )
                    }
                    maximumDerivative = Math.max(maximumDerivative, value * inverseKnotDelta)
                }
            }
            maximumDerivative /= minimumWeight
        } else {
            for (let poleIndex = 1; poleIndex < unperiodizedPoleCount; poleIndex += 1) {
                const currentPole = poles[poleIndex % poleCount]
                const previousPole = poles[(poleIndex - 1) % poleCount]
                const knotDelta = knotVector[poleIndex + degree] - knotVector[poleIndex]
                if (knotDelta === 0) {
                    continue
                }
                const value =
                    (Math.abs(currentPole[0] - previousPole[0]) +
                        Math.abs(currentPole[1] - previousPole[1]) +
                        Math.abs(currentPole[2] - previousPole[2])) *
                    (1 / knotDelta)
                maximumDerivative = Math.max(maximumDerivative, value)
            }
        }

        maximumDerivative *= degree
        // Compute the reciprocal speed bound before applying the 3D tolerance, just as
        // each pole difference is multiplied by a reciprocal knot width above. Dividing
        // directly changes rounding. The smallest positive normal double bounds the divisor.
        const derivativeFloor = 2.2250738585072014e-308
        return tolerance3d * (1 / Math.max(maximumDerivative, derivativeFloor))
    }

    /**
     * Computes the offset along the tangent, optionally normalized by the curve speed.
     *
     * @param {object} curve B-spline curve adaptor.
     * @param {number[]} point Projection target.
     * @param {number} parameter Curve parameter.
     * @param {number[]} adaptorBounds Complete adaptor domain.
     * @param {boolean} [normalized=true] Whether to divide the dot product by tangent magnitude.
     * @param {object|null} [adaptorCache=null] Cached knot span shared by successive evaluations.
     * @param {import('../curves/types.mjs').ProjectionDerivativeAdaptor|null} [evaluate=null]
     * Private derivative adaptor for this projection, or null for ordinary evaluation.
     * @returns {number} Scalar residual, or NaN for a singular tangent.
     * @private
     */
    static #evaluateLocalCurveProjectionValue(curve, point, parameter, adaptorBounds, normalized = true, adaptorCache = null, evaluate = null) {
        if (evaluate !== null) {
            const scratch = BsplineCurveProjection.#derivativeScratch
            if (evaluate.readInto(parameter, 1, scratch)) {
                return BsplineCurveProjection.#localProjectionValue(point, scratch, normalized)
            }
        }
        const derivatives = evaluate
            ? evaluate.read(parameter, 1)
            : BsplineCurve.evaluateDerivatives(curve, parameter, 1, { clampParameter: false, adaptorBounds, adaptorCache })
        const curvePoint = derivatives[0]
        const tangent = derivatives[1]
        const speed = Math.sqrt(Vector3.dot(tangent, tangent))
        // Accumulate the dot product in X, Y, Z order without allocating an offset vector.
        const value =
            (curvePoint[0] - point[0]) * tangent[0] + (curvePoint[1] - point[1]) * tangent[1] + (curvePoint[2] - point[2]) * tangent[2]
        return normalized ? (speed > 1e-20 ? value / speed : NaN) : value
    }

    /**
     * Projects the offset onto a packed tangent with the same component order and speed guard as the vector path.
     * @param {number[]} point Fixed projection target.
     * @param {Float64Array} derivatives Position at 0..2 and tangent at 3..5.
     * @param {boolean} normalized Whether to divide by the tangent length.
     * @returns {number} Tangential offset, or NaN when the requested normalization has a vanishing divisor.
     * @private
     */
    static #localProjectionValue(point, derivatives, normalized) {
        const tangentX = derivatives[3]
        const tangentY = derivatives[4]
        const tangentZ = derivatives[5]
        const speed = Math.sqrt(tangentX * tangentX + tangentY * tangentY + tangentZ * tangentZ)
        const value =
            (derivatives[0] - point[0]) * tangentX + (derivatives[1] - point[1]) * tangentY + (derivatives[2] - point[2]) * tangentZ
        return normalized ? (speed > 1e-20 ? value / speed : NaN) : value
    }

    /**
     * Computes the Newton residual and slope from packed derivatives without allocating vectors.
     *
     * On a shared polynomial span, one second-order evaluation supplies both values.
     * Elsewhere, read the first-order residual before evaluating the second derivative.
     * The two evaluations share span history and accumulate dot products in X, Y, Z order.
     * @param {number[]} point Fixed projection target.
     * @param {number} parameter B-spline parameter in the curve's knot domain or its allowed extension.
     * @param {import('../curves/types.mjs').ProjectionDerivativeAdaptor} evaluate Private derivative adaptor of this solve.
     * @returns {{value: number, derivative: number}|null|undefined} Residual and slope, null for a singular tangent or invalid residual,
     * or undefined if the evaluator needs separate output arrays.
     * @private
     */
    static #writeLocalCurveProjectionValues(point, parameter, evaluate) {
        const scratch = BsplineCurveProjection.#derivativeScratch
        let residual
        if (evaluate.sharesPolynomialDerivatives(parameter)) {
            if (!evaluate.readInto(parameter, 2, scratch)) {
                return undefined
            }
        } else {
            if (!evaluate.readInto(parameter, 1, scratch)) {
                return undefined
            }
            residual = BsplineCurveProjection.#localProjectionValue(point, scratch, true)
            if (!evaluate.readInto(parameter, 2, scratch)) {
                // The tangent evaluation already advanced the span. Continue there when reading the second derivative.
                return BsplineCurveProjection.#finishLocalCurveProjectionValues(point, residual, evaluate.read(parameter, 2))
            }
        }
        const offsetX = scratch[0] - point[0]
        const offsetY = scratch[1] - point[1]
        const offsetZ = scratch[2] - point[2]
        const tangentX = scratch[3]
        const tangentY = scratch[4]
        const tangentZ = scratch[5]
        const secondX = scratch[6]
        const secondY = scratch[7]
        const secondZ = scratch[8]
        // Apply the same singularity threshold to both evaluation orders before dividing by the tangent length.
        const tangentLength = Math.sqrt(tangentX * tangentX + tangentY * tangentY + tangentZ * tangentZ)
        if (!Number.isFinite(tangentLength) || tangentLength <= 1e-20) {
            return null
        }
        const tangentSecond = tangentX * secondX + tangentY * secondY + tangentZ * secondZ
        const offsetSecond = offsetX * secondX + offsetY * secondY + offsetZ * secondZ
        if (residual === undefined) {
            const stateResidual = (offsetX * tangentX + offsetY * tangentY + offsetZ * tangentZ) / tangentLength
            const derivative =
                tangentLength + offsetSecond / tangentLength - (stateResidual * tangentSecond) / (tangentLength * tangentLength)
            return Number.isFinite(stateResidual) ? { value: stateResidual, derivative } : null
        }
        if (!Number.isFinite(residual)) {
            return null
        }
        const derivative = tangentLength + offsetSecond / tangentLength - (residual * tangentSecond) / (tangentLength * tangentLength)
        return { value: residual, derivative }
    }

    /**
     * Completes a packed first-order evaluation using separately allocated second-order data.
     * @param {number[]} point Fixed projection target.
     * @param {number} residual Normalized tangential offset already computed for this parameter.
     * @param {number[][]} derivatives Position, tangent and second derivative in separate arrays.
     * @returns {{value: number, derivative: number}|null}
     * Residual and slope, or null for missing derivatives, a singular tangent or an invalid residual.
     * @private
     */
    static #finishLocalCurveProjectionValues(point, residual, derivatives) {
        const curvePoint = derivatives[0]
        const tangent = derivatives[1]
        const secondDerivative = derivatives[2]
        if (!curvePoint || !tangent || !secondDerivative) {
            return null
        }
        const speed = Math.sqrt(Vector3.dot(tangent, tangent))
        if (!Number.isFinite(speed) || speed <= 1e-20 || !Number.isFinite(residual)) {
            return null
        }
        const derivative =
            speed +
            Vector3.dot(Vector3.subtract(curvePoint, point), secondDerivative) / speed -
            (residual * Vector3.dot(tangent, secondDerivative)) / (speed * speed)
        return { value: residual, derivative }
    }

    /**
     * Checks the first or last sampled interval for a minimum missed by interior sample comparisons.
     *
     * If the endpoint is separated from the target, search its interval when the squared-distance
     * derivative crosses zero, when the two offsets make a right or obtuse angle, or when the
     * absolute derivative at the endpoint falls below 1e-7.
     *
     * @param {object} curve Retained B-spline basis.
     * @param {number[]|null} adaptorBounds Bounds of the projection adaptor.
     * @param {{parameter: number, distance: number}} firstSample First adjacent outer sample.
     * @param {{parameter: number, distance: number}} secondSample Second adjacent outer sample.
     * @param {number[]} point Fixed projection point.
     * @param {0|1} endpointSide `0` tests the lower endpoint and `1` the upper endpoint.
     * @param {import('../curves/types.mjs').ProjectionDerivativeAdaptor|null} [evaluate=null]
     * Private derivative adaptor for this projection, or null for ordinary evaluation.
     * @returns {boolean} Whether the endpoint interval needs a root search.
     * @private
     */
    static #shouldSearchBsplineCurveEndpointInterval(curve, adaptorBounds, firstSample, secondSample, point, endpointSide, evaluate = null) {
        const endpointSample = endpointSide === 0 ? firstSample : secondSample
        if (!(endpointSample.distance > 1e-14) || !Number.isFinite(endpointSample.distance)) {
            return false
        }
        // Only positions and tangents are needed to compare the endpoint and its neighboring sample.
        const options = { clampParameter: false, adaptorBounds }
        const [firstPoint, firstTangent] = evaluate ? evaluate.read(firstSample.parameter, 1) : BsplineCurve.evaluateDerivatives(curve, firstSample.parameter, 1, options)
        const [secondPoint, secondTangent] = evaluate ? evaluate.read(secondSample.parameter, 1) : BsplineCurve.evaluateDerivatives(curve, secondSample.parameter, 1, options)
        const firstOffset = Vector3.subtract(firstPoint, point)
        const secondOffset = Vector3.subtract(secondPoint, point)
        const firstDerivative = Vector3.dot(firstTangent, firstOffset)
        const secondDerivative = Vector3.dot(secondTangent, secondOffset)
        if (!Number.isFinite(firstDerivative) || !Number.isFinite(secondDerivative)) {
            return false
        }

        const endpointDerivative = endpointSide === 0 ? firstDerivative : secondDerivative
        return firstDerivative * secondDerivative <= 0 || Vector3.dot(firstOffset, secondOffset) <= 0 || 2 * Math.abs(endpointDerivative) < 1e-7
    }

    /**
     * Refines a sign-changing bracket with Brent's method and Newton corrections.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number[]} point Fixed 3D point.
     * @param {number} firstParameter Lower bracket parameter.
     * @param {number} firstResidual Residual at the lower bracket.
     * @param {number} secondParameter Upper bracket parameter.
     * @param {number} secondResidual Residual at the upper bracket.
     * @param {number} tolerance Parameter-step tolerance.
     * @param {number[]|null} [adaptorBounds=null] Full curve bounds for evaluation, or null for the natural domain.
     * @param {import('../curves/types.mjs').ProjectionDerivativeAdaptor|null} [evaluate=null]
     * Private derivative adaptor for this projection, or null for ordinary evaluation.
     * @returns {number} Refined root parameter.
     * @private
     */
    static #solveMathFunctionRootsBracket(
        curve,
        point,
        firstParameter,
        firstResidual,
        secondParameter,
        secondResidual,
        tolerance,
        adaptorBounds = null,
        evaluate = null
    ) {
        return solveBracketedFunctionRoot(
            (parameter) => BsplineCurveProjection.evaluateCurveProjectionRootState(curve, point, parameter, adaptorBounds, null, evaluate),
            firstParameter,
            firstResidual,
            secondParameter,
            secondResidual,
            tolerance
        )
    }
}
