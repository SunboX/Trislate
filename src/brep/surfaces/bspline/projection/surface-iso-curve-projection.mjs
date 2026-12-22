import { StepMeshingScope } from '../../../transfer/private-step-meshing-scope.mjs'
import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { BsplineSurface } from '../evaluation/surface-evaluation.mjs'
import { BsplineCurveProjection } from './curve-projection.mjs'
import { BsplineProjectionResolution } from './surface-projection-resolution.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { resolveBsplineBoundaryIso, boundaryIsoBoxDistance } from '../domain/boundary-isos.mjs'
import { evaluateBsplineIsoLattice } from './iso-lattice.mjs'
import { resolveBsplineSurfaceEvaluationContext } from '../evaluation/surface-evaluation-context.mjs'
import { resolveLinearBsplineCurveExtremum } from '../extrema/linear-bspline-curve-extrema.mjs'
import { createPrivateProjectionDerivatives } from '../curves/private-projection-derivatives.mjs'

/** Projects points and curves onto isoparametric B-spline surface curves. */
export class BsplineIsoProjection {
    static #debuggedIsoCurves = new WeakSet()
    // Only cache isocurves whose owners guarantee their control data will stay unchanged.
    static #preparedIsoCurves = new WeakMap()

    /**
     * Refines a surface projection by solving one parameter at a time on extracted B-spline curves.
     *
     * For each axis, test the two boundary curves and the curve through the seed.
     * If the distance improves but still exceeds tolerance, alternate fixed V and fixed U
     * for up to five passes. This lets a projection converge to a boundary minimum even
     * when the initial surface search selected a nearby interior minimum.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @param {number[]} seedUv Best UV from the closest-point solve.
     * @param {number} seedDistance Squared point distance at `seedUv`.
     * @param {{precision?: number, onTrace?: (trace: object) => void}} [options={}]
     * Spatial tolerance and optional callback receiving the completed search trace.
     * @returns {{uv: number[], distance: number}} Potentially improved UV plus squared point distance.
     * @internal
     */
    static refineBsplineSurfaceProjectionByIsoCurves(surface, point, seedUv, seedDistance, options = {}) {
        const isoOptions = {
            precision: options?.precision
        }
        const precision = BsplineProjectionResolution.resolveProjectionPrecision(options)
        let bestUv = seedUv.slice(0, 2)
        let bestDistance = Number.isFinite(seedDistance)
            ? seedDistance
            : GeometryMath.pointDistanceSquared(point, BsplineSurface.evaluatePoint(surface, bestUv))

        // Keep a seed already within one tenth of the requested precision. Further projections
        // can move a coordinate by one unit in the last place and change strict mesh predicates.
        if (Math.sqrt(Math.max(bestDistance, 0)) < precision / 10) {
            const result = { uv: bestUv, distance: bestDistance }
            options?.onTrace?.({ seedUv, seedDistance, staticIsoCandidates: [], iterations: [], result })
            return result
        }

        // The target and precision stay fixed throughout the alternating search. Reuse an axis's
        // last result when its fixed parameter repeats and no callback can observe reuse.
        const retained = StepMeshingScope.getUnobservedGeometryState(surface) && BsplineIsoProjection.#hasUnobservedOptions(options) ? [null, null] : null
        /**
         * Projects the target onto an iso chosen by the alternating U/V search.
         * @param {0|1} axis Fixed coordinate axis.
         * @param {number} value Exact location of the isoparametric curve on that axis.
         * @returns {{uv: number[], distance: number}} Projected UV and squared distance to the target.
         */
        const projectInterior = (axis, value) => {
            const previous = retained?.[axis]
            if (previous && Object.is(previous.value, value)) {
                return previous.result
            }
            const result = BsplineIsoProjection.projectPointToIsoLine(surface, point, axis, value, isoOptions)
            if (retained) {
                retained[axis] = { value, result }
            }
            return result
        }
        const staticIsoCandidates = []
        const debugIterations = []
        const fixedParameters = [surface.uDomain[0], surface.uDomain[1], bestUv[0], surface.vDomain[0], surface.vDomain[1], bestUv[1]]
        for (let candidateIndex = 0; candidateIndex < fixedParameters.length; candidateIndex += 1) {
            const fixedAxis = candidateIndex < 3 ? 0 : 1
            const side = candidateIndex % 3
            const boundary = side < 2 ? resolveBsplineBoundaryIso(surface, fixedAxis, side) : null
            // The pole hull bounds the whole boundary curve. Skip it only when its box
            // is already farther away than the best projection.
            if (boundary && boundaryIsoBoxDistance(boundary, point) > Math.sqrt(Math.max(bestDistance, 0))) {
                staticIsoCandidates.push(null)
                continue
            }
            const candidate = side === 2
                ? projectInterior(fixedAxis, fixedParameters[candidateIndex])
                : BsplineIsoProjection.projectPointToIsoLine(surface, point, fixedAxis, fixedParameters[candidateIndex], {
                      ...isoOptions,
                      preparedIso: boundary?.isoCurve
                  })
            staticIsoCandidates.push(candidate)
            // Compare 3D distances. Distinct squared distances can round to the same
            // square root, in which case the earlier candidate wins.
            if (Math.sqrt(candidate.distance) < Math.sqrt(bestDistance)) {
                bestUv = candidate.uv
                bestDistance = candidate.distance
            }
        }

        let previousUv = seedUv.slice(0, 2)
        let iteration = 0
        while (iteration < 5 && (previousUv[0] !== bestUv[0] || previousUv[1] !== bestUv[1]) && Math.sqrt(bestDistance) > precision) {
            previousUv = bestUv.slice()

            const vIsoCandidate = projectInterior(1, bestUv[1])
            if (Math.sqrt(vIsoCandidate.distance) < Math.sqrt(bestDistance)) {
                bestUv = vIsoCandidate.uv
                bestDistance = vIsoCandidate.distance
            }

            const uIsoCandidate = projectInterior(0, bestUv[0])
            if (Math.sqrt(uIsoCandidate.distance) < Math.sqrt(bestDistance)) {
                bestUv = uIsoCandidate.uv
                bestDistance = uIsoCandidate.distance
            }
            debugIterations.push({ vIsoCandidate, uIsoCandidate, bestUv: bestUv.slice(), bestDistance })

            iteration += 1
        }

        const result = {
            uv: bestUv,
            distance: bestDistance
        }
        options?.onTrace?.({ seedUv, seedDistance, staticIsoCandidates, iterations: debugIterations, result })
        return result
    }

    /**
     * Checks whether the search may reuse candidates without exposing shared records to a callback.
     * Leave accessors untouched until the completed solve reports its trace.
     * @param {object|null|undefined} options Projection options supplied to the alternating iso solve.
     * @returns {boolean} Whether an ordinary options record has no trace callback or accessor.
     */
    static #hasUnobservedOptions(options) {
        if (options == null) {
            return true
        }
        if (typeof options !== 'object') {
            return false
        }
        try {
            const prototype = Object.getPrototypeOf(options)
            if (prototype !== Object.prototype && prototype !== null) {
                return false
            }
            const descriptor = Object.getOwnPropertyDescriptor(options, 'onTrace')
            return descriptor ? Object.hasOwn(descriptor, 'value') && descriptor.value == null : !('onTrace' in options)
        } catch {
            return false
        }
    }

    /**
     * Projects a 3D point onto a B-spline surface curve with one fixed coordinate.
     *
     * With a previous parameter, try local continuation first. Otherwise search the entire
     * isocurve for a minimum. If the curve solve fails, sample the surface along the free
     * axis and refine the best bracket with a golden-section search.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @param {0|1} fixedAxis Use 0 for fixed U or 1 for fixed V and solve for the other coordinate.
     * @param {number} fixedValue Fixed parameter value.
     * @param {{precision?: number, extendBounds?: boolean, seedVariable?: number, preparedIso?: object}} [options={}] Projection options.
     * @returns {{uv: number[], distance: number}} Best UV on the iso line plus squared point distance.
     * @internal
     */
    static projectPointToIsoLine(surface, point, fixedAxis, fixedValue, options = {}) {
        const fixedDomain = fixedAxis === 0 ? surface.uDomain : surface.vDomain
        const variableDomain = fixedAxis === 0 ? surface.vDomain : surface.uDomain
        // The extrema search can return a coordinate just outside the natural domain.
        // Retain the exact value because clamping would select a different curve.
        const resolvedFixedValue = Number(fixedValue)
        const fixedAxisName = fixedAxis === 0 ? 'u' : 'v'
        const precision = BsplineProjectionResolution.resolveProjectionPrecision({ precision: options?.precision })
        const extendBounds = options?.extendBounds !== false
        const cacheableBoundary = resolvedFixedValue === fixedDomain[0] || resolvedFixedValue === fixedDomain[1]
        const boundarySide = resolvedFixedValue === fixedDomain[1] ? 1 : 0
        const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface)?.resolveSurface(surface) ?? null
        const cachedProjection = cacheableBoundary
            ? surfaceContext?.getBoundaryIsoProjection(point, fixedAxis, boundarySide, precision, extendBounds)
            : undefined
        if (cachedProjection) {
            return cachedProjection
        }
        const cachedSampleBatch = surfaceContext?.getIsoSampleBatch(fixedAxis, resolvedFixedValue, precision, extendBounds)
        // Extract the control net directly from the surface, independent of the cached fixed-axis basis.
        const isoCurve =
            cachedSampleBatch?.isoCurve ??
            options?.preparedIso ??
            BsplineIsoProjection.resolveIsoCurvePoles(surface, fixedAxis, resolvedFixedValue)
        // A sample batch or caller can supply an immutable isocurve. Reuse its bounded
        // descriptor, endpoint coordinates and continuation interval across projections.
        const prepared = isoCurve
            ? BsplineIsoProjection.#resolvePreparedIsoCurve(
                  isoCurve,
                  variableDomain,
                  isoCurve === cachedSampleBatch?.isoCurve || isoCurve === options?.preparedIso
              )
            : null
        const curve = prepared?.curve ?? null
        if (prepared) {
            // Check the two natural endpoints before extending the search interval.
            // The endpoint coincidence tolerance is 1e-7 in working units and does not
            // scale with the requested projection precision.
            for (let endpointIndex = 0; endpointIndex < 2; endpointIndex += 1) {
                const parameter = variableDomain[endpointIndex]
                const distance = GeometryMath.pointDistanceSquared(
                    point,
                    BsplineIsoProjection.#preparedIsoEndpoint(prepared, endpointIndex)
                )
                if (Math.sqrt(Math.max(distance, 0)) <= 1e-7) {
                    const result = {
                        uv: fixedAxis === 0 ? [resolvedFixedValue, parameter] : [parameter, resolvedFixedValue],
                        distance
                    }
                    if (cacheableBoundary) {
                        surfaceContext?.setBoundaryIsoProjection(point, fixedAxis, boundarySide, precision, extendBounds, result)
                    }
                    return result
                }
            }
        }
        if (Number.isFinite(options?.seedVariable) && isoCurve) {
            const computedContinuation = BsplineIsoProjection.#projectPreparedIsoContinuation(
                surface,
                point,
                fixedAxis,
                resolvedFixedValue,
                options.seedVariable,
                variableDomain,
                isoCurve,
                prepared,
                precision
            )
            const continuationUv =
                fixedAxis === 0 ? [resolvedFixedValue, computedContinuation.parameter] : [computedContinuation.parameter, resolvedFixedValue]
            // Only evaluate the fixed-axis basis when the continuation returned no Cartesian point.
            const continuationPoint =
                computedContinuation.point ??
                BsplineSurface.evaluatePointFromPreparedFixedAxis(
                    surface,
                    fixedAxisName,
                    cachedSampleBatch?.fixedState ??
                        BsplineSurface.preparePointAxisState(surface, fixedAxisName, resolvedFixedValue, {
                            clampUv: false,
                            surfaceContext
                        }),
                    computedContinuation.parameter,
                    {
                        clampUv: false
                    }
                )
            return {
                uv: continuationUv,
                distance: GeometryMath.pointDistanceSquared(point, continuationPoint)
            }
        }
        const fixedState =
            cachedSampleBatch?.fixedState ??
            BsplineSurface.preparePointAxisState(surface, fixedAxisName, resolvedFixedValue, {
                clampUv: false,
                surfaceContext
            })

        let variableBounds = cachedSampleBatch?.variableBounds
        let sampleCount = cachedSampleBatch?.sampleCount
        if (!variableBounds) {
            const variableRange = variableDomain[1] - variableDomain[0]
            const closed = extendBounds && (curve
                ? BsplineIsoProjection.#isClosedCurve(curve)
                : BsplineIsoProjection.#isBsplineSurfaceIsoCurveClosed(surface, fixedAxis, resolvedFixedValue, fixedState))
            const variableExtension = !extendBounds || closed ? 0 : Math.min(
                BsplineIsoProjection.#resolveIsoCurveProjectionTolerance(surface, fixedAxis, resolvedFixedValue, precision, isoCurve),
                Math.abs(variableRange) * 0.1
            )
            variableBounds = [variableDomain[0] - variableExtension, variableDomain[1] + variableExtension]
            const variableControlPointCount = fixedAxis === 0 ? (surface.controlPoints?.[0]?.length ?? 0) : (surface.controlPoints?.length ?? 0)
            sampleCount = Math.max(24, Math.min(128, variableControlPointCount * 16))
        }
        if (isoCurve) {
            // A global solve over the extracted curve needs no seed. Delay sampling
            // the surface until this search fails to find a point.
            const projection = BsplineIsoProjection.#refineBsplineSurfaceIsoLineParameterWithCurveNewton(
                surface,
                point,
                fixedAxis,
                resolvedFixedValue,
                variableBounds[0],
                variableBounds,
                isoCurve,
                precision,
                false,
                true
            )
            if (projection.point) {
                if (!cachedSampleBatch) {
                    surfaceContext?.setIsoSampleBatch(fixedAxis, resolvedFixedValue, precision, extendBounds, {
                        fixedState,
                        isoCurve,
                        variableBounds,
                        sampleCount
                    })
                }
                const result = {
                    uv: fixedAxis === 0 ? [resolvedFixedValue, projection.parameter] : [projection.parameter, resolvedFixedValue],
                    // A local solve can move the point without updating the sampling gap.
                    // The alternating search compares that retained gap when available.
                    distance: projection.gap === undefined ? GeometryMath.pointDistanceSquared(point, projection.point) : projection.gap * projection.gap
                }
                if (cacheableBoundary) {
                    surfaceContext?.setBoundaryIsoProjection(point, fixedAxis, boundarySide, precision, extendBounds, result)
                }
                return result
            }
        }
        const hasSamplePoints = Array.isArray(cachedSampleBatch?.points)
        const sampleParameters = hasSamplePoints ? null : new Array(sampleCount + 1)
        const samplePoints = hasSamplePoints ? null : new Array(sampleCount + 1)

        let bestVariableValue = variableBounds[0]
        let bestDistance = Infinity
        let bestIndex = 0

        for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex += 1) {
            const variableValue =
                cachedSampleBatch?.parameters?.[sampleIndex] ?? GeometryMath.lerp(variableBounds[0], variableBounds[1], sampleIndex / sampleCount)
            const sampledPoint =
                cachedSampleBatch?.points?.[sampleIndex] ??
                BsplineSurface.evaluatePointFromPreparedFixedAxis(surface, fixedAxisName, fixedState, variableValue, { clampUv: false })
            if (sampleParameters) {
                sampleParameters[sampleIndex] = variableValue
                samplePoints[sampleIndex] = sampledPoint
            }
            const distance = GeometryMath.pointDistanceSquared(point, sampledPoint)
            if (distance < bestDistance) {
                bestDistance = distance
                bestVariableValue = variableValue
                bestIndex = sampleIndex
            }
        }
        if (sampleParameters) {
            surfaceContext?.setIsoSampleBatch(fixedAxis, resolvedFixedValue, precision, extendBounds, {
                fixedState,
                isoCurve,
                variableBounds,
                sampleCount,
                parameters: sampleParameters,
                points: samplePoints
            })
        }

        const lowerValue = GeometryMath.lerp(variableBounds[0], variableBounds[1], Math.max(bestIndex - 1, 0) / sampleCount)
        const upperValue = GeometryMath.lerp(variableBounds[0], variableBounds[1], Math.min(bestIndex + 1, sampleCount) / sampleCount)
        const refinedVariableValue = BsplineIsoProjection.#refineIsoLineParameter(
            surface,
            point,
            fixedAxis,
            resolvedFixedValue,
            lowerValue,
            upperValue,
            variableBounds,
            fixedState
        )
        const computedRefinement = BsplineIsoProjection.#refineBsplineSurfaceIsoLineParameterWithCurveNewton(
            surface,
            point,
            fixedAxis,
            resolvedFixedValue,
            refinedVariableValue,
            variableBounds,
            isoCurve,
            precision
        )
        const computedRefinedVariableValue = computedRefinement.parameter
        const refinedUv = fixedAxis === 0 ? [resolvedFixedValue, computedRefinedVariableValue] : [computedRefinedVariableValue, resolvedFixedValue]
        const refinedPoint =
            computedRefinement.point ??
            BsplineSurface.evaluatePointFromPreparedFixedAxis(surface, fixedAxisName, fixedState, computedRefinedVariableValue, { clampUv: false })
        const refinedDistance =
            computedRefinement.gap === undefined ? GeometryMath.pointDistanceSquared(point, refinedPoint) : computedRefinement.gap * computedRefinement.gap

        // The extracted curve and the full surface can round the same UV differently.
        // Prefer the point from a successful curve solve, even if a surface sample
        // appears closer. The difference can reverse a later comparison with the Newton result.
        const result =
            computedRefinement.point || refinedDistance < bestDistance
                ? {
                      uv: refinedUv,
                      distance: refinedDistance
                  }
                : {
                      uv: fixedAxis === 0 ? [resolvedFixedValue, bestVariableValue] : [bestVariableValue, resolvedFixedValue],
                      distance: bestDistance
                  }
        if (cacheableBoundary) {
            surfaceContext?.setBoundaryIsoProjection(point, fixedAxis, boundarySide, precision, extendBounds, result)
        }
        return result
    }

    /**
     * Projects a point onto a prepared isocurve using local continuation or a global minimum search.
     *
     * @param {object} curve Prepared B-spline isocurve.
     * @param {number[]} point Fixed 3D point.
     * @param {number} seedVariable Initial parameter.
     * @param {number[]} variableBounds Parameter interval for the global search.
     * @param {number} [parameterTolerance=1e-7] Requested projection precision in model units.
     * @param {boolean} [continuationOnly=false] Whether to try a local solve from the previous parameter before the global search.
     * @param {boolean} [computedProjectionOnly=false] Whether to return a null point when the search yields no candidate.
     * @param {object|null} [privateInput=null] STEP meshing lifetime for the freshly constructed working iso curve.
     * @returns {{parameter: number, point: number[]|null, gap?: number}} Parameter, Cartesian point if available and optional sampling gap.
     */
    static projectBsplineIsoCurve(
        curve,
        point,
        seedVariable,
        variableBounds,
        parameterTolerance = 1e-7,
        continuationOnly = false,
        computedProjectionOnly = false,
        privateInput = null
    ) {
        if (continuationOnly) {
            const projection = BsplineIsoProjection.#solveProjectionContinuation(
                curve,
                point,
                seedVariable,
                BsplineIsoProjection.#resolveProjectionContinuationBounds(curve, parameterTolerance),
                parameterTolerance,
                privateInput
            )
            if (projection) {
                return projection
            }
        }
        const debugIsoCurveRoot = typeof process !== 'undefined' && process?.env?.DEBUG_ISO_CURVE_ROOT === '1'
        const linearParameterTolerance = curve.degree === 1 ? BsplineCurveProjection.resolveCurveParameterResolution(curve, 1e-7) : 0
        const linearExtremum =
            curve.degree === 1
                ? resolveLinearBsplineCurveExtremum(
                      curve,
                      point,
                      variableBounds,
                      linearParameterTolerance,
                      (bounds) =>
                          BsplineCurveProjection.collectMathFunctionRoots(
                              curve,
                              point,
                              bounds,
                              linearParameterTolerance,
                              debugIsoCurveRoot,
                              0,
                              variableBounds
                          ),
                      (parameter) => BsplineCurveProjection.evaluateCurveProjectionRootState(curve, point, parameter, variableBounds)
                  )
                : null
        if (curve.degree === 1) {
            const projection = BsplineCurveProjection.resolveGeometricCurveProjection(
                curve,
                point,
                linearExtremum,
                variableBounds,
                parameterTolerance,
                privateInput
            )
            if (projection) {
                return { parameter: projection.parameter, point: projection.point }
            }
        }
        // Search all knot spans in a single parameter interval before choosing the closest
        // minimum. Splitting at breaks in second-derivative continuity changes brackets
        // near repeated knots and can hide a minimum near one end of an almost closed curve.
        const extremaProjection = BsplineCurveProjection.solveCurveProjectionRoot(
            curve,
            point,
            seedVariable,
            variableBounds,
            parameterTolerance,
            debugIsoCurveRoot,
            0,
            variableBounds,
            privateInput
        )
        const projection = BsplineCurveProjection.resolveGeometricCurveProjection(curve, point, extremaProjection, variableBounds, parameterTolerance, privateInput)
        if (computedProjectionOnly && !projection?.point) {
            return { parameter: seedVariable, point: null }
        }
        const parameter = projection?.parameter ?? GeometryMath.clampToRange(seedVariable, variableBounds)

        return {
            parameter,
            point: projection?.point ?? BsplineCurve.evaluateDerivatives(curve, parameter, 0)[0] ?? null,
            gap: projection?.gap
        }
    }

    /**
     * Refines one 1D iso-line projection bracket with a golden-section search.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @param {0|1} fixedAxis Use 0 for fixed U or 1 for fixed V and solve for the other coordinate.
     * @param {number} fixedValue Fixed parameter value.
     * @param {number} lowerValue Lower variable bound.
     * @param {number} upperValue Upper variable bound.
     * @param {number[]|null} [variableBounds=null] Optional variable parameter bounds.
     * @param {object|null} [fixedState=null] Optional exact prepared fixed-axis state.
     * @returns {number} Refined variable parameter value.
     * @private
     */
    static #refineIsoLineParameter(
        surface,
        point,
        fixedAxis,
        fixedValue,
        lowerValue,
        upperValue,
        variableBounds = null,
        fixedState = null
    ) {
        const variableDomain = variableBounds ?? (fixedAxis === 0 ? surface.vDomain : surface.uDomain)
        let left = GeometryMath.clampToRange(Math.min(lowerValue, upperValue), variableDomain)
        let right = GeometryMath.clampToRange(Math.max(lowerValue, upperValue), variableDomain)
        if (Math.abs(right - left) <= 1e-12) {
            return left
        }

        const goldenRatio = 0.6180339887498949
        let first = right - (right - left) * goldenRatio
        let second = left + (right - left) * goldenRatio
        let firstDistance = BsplineIsoProjection.#resolveIsoLineDistanceSquared(surface, point, fixedAxis, fixedValue, first, fixedState)
        let secondDistance = BsplineIsoProjection.#resolveIsoLineDistanceSquared(surface, point, fixedAxis, fixedValue, second, fixedState)

        for (let iteration = 0; iteration < 48; iteration += 1) {
            if (firstDistance <= secondDistance) {
                right = second
                second = first
                secondDistance = firstDistance
                first = right - (right - left) * goldenRatio
                firstDistance = BsplineIsoProjection.#resolveIsoLineDistanceSquared(surface, point, fixedAxis, fixedValue, first, fixedState)
            } else {
                left = first
                first = second
                firstDistance = secondDistance
                second = left + (right - left) * goldenRatio
                secondDistance = BsplineIsoProjection.#resolveIsoLineDistanceSquared(surface, point, fixedAxis, fixedValue, second, fixedState)
            }
        }

        return firstDistance <= secondDistance ? first : second
    }

    /**
     * Evaluates the squared point distance on one fixed B-spline iso line.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point 3D point in model space.
     * @param {0|1} fixedAxis Use 0 for fixed U or 1 for fixed V and solve for the other coordinate.
     * @param {number} fixedValue Fixed parameter value.
     * @param {number} variableValue Variable parameter value.
     * @param {object|null} [fixedState=null] Optional exact prepared fixed-axis state.
     * @returns {number} Squared point distance.
     * @private
     */
    static #resolveIsoLineDistanceSquared(surface, point, fixedAxis, fixedValue, variableValue, fixedState = null) {
        if (fixedState) {
            return GeometryMath.pointDistanceSquared(
                point,
                BsplineSurface.evaluatePointFromPreparedFixedAxis(surface, fixedAxis === 0 ? 'u' : 'v', fixedState, variableValue, {
                    clampUv: false
                })
            )
        }
        const uv = fixedAxis === 0 ? [fixedValue, variableValue] : [variableValue, fixedValue]
        return GeometryMath.pointDistanceSquared(point, BsplineSurface.evaluatePoint(surface, uv, { clampUv: false }))
    }

    /**
     * Converts a 3D tolerance into the permitted extension along the free isocurve parameter.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} fixedAxis Fixed iso axis, `0` for U and `1` for V.
     * @param {number} fixedValue Fixed iso parameter.
     * @param {number} [precision=1e-7] 3D projection precision.
     * @param {object|null} [preparedCurve=null] Optional exact iso-curve descriptor prepared by the caller.
     * @returns {number} Parameter extension before capping, or zero for an invalid curve.
     * @private
     */
    static #resolveIsoCurveProjectionTolerance(surface, fixedAxis, fixedValue, precision = 1e-7, preparedCurve = null) {
        const projectionPrecision = BsplineProjectionResolution.resolveProjectionPrecision({ precision })
        const curve = preparedCurve ?? BsplineIsoProjection.resolveIsoCurvePoles(surface, fixedAxis, fixedValue)
        if (!curve || curve.poles.length < 2 || curve.degree <= 0 || curve.knotVector.length < curve.poles.length + curve.degree + 1) {
            return 0
        }

        // An extracted isocurve uses the same reciprocal speed bound and periodic
        // pole indexing as any other spatial B-spline.
        return BsplineCurveProjection.resolveCurveParameterResolution({ ...curve, controlPoints: curve.poles }, projectionPrecision)
    }

    /**
     * Builds one exact B-spline iso curve pole lattice from a tensor-product B-spline surface.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} fixedAxis Fixed iso axis, `0` for U and `1` for V.
     * @param {number} fixedValue Fixed iso parameter.
     * @param {{basis: number[], span: number}|null} [fixedState=null]
     * Optional prepared fixed-axis state retained for caller cache compatibility.
     * @returns {{degree: number, knotVector: number[], poles: number[][], weights: number[]|null, periodic: boolean}|null}
     * Iso curve descriptor.
     * @internal
     */
    static resolveIsoCurvePoles(surface, fixedAxis, fixedValue, fixedState = null) {
        if (surface?.type !== 'bspline_surface') {
            return null
        }

        const iso = evaluateBsplineIsoLattice(surface, fixedAxis, fixedValue)
        if (iso && !iso.weights && typeof process !== 'undefined' && process?.env?.DEBUG_ISO_CURVE_ROOT === '1') {
            const fixedCurve = {
                type: 'bspline_curve',
                degree: fixedAxis === 0 ? surface.uDegree : surface.vDegree,
                controlPoints: fixedAxis === 0 ? surface.controlPoints.map((row) => row[0]) : surface.controlPoints[0],
                knotVector: fixedAxis === 0 ? surface.uKnotVector : surface.vKnotVector,
                periodic: fixedAxis === 0 ? surface.uPeriodic === true : surface.vPeriodic === true,
                domain: fixedAxis === 0 ? surface.uDomain : surface.vDomain
            }
            console.log(
                'ISO_FIXED_CURVE_EVALUATORS',
                JSON.stringify({
                    fixedAxis,
                    fixedValue,
                    periodic: fixedCurve.periodic,
                    evaluatedPosition: iso.poles[0],
                    standardPoint: BsplineCurve.evaluatePoint(fixedCurve, fixedValue)
                })
            )
        }
        return iso
    }

    /**
     * Projects a point onto an extracted isocurve by solving for stationary distance.
     *
     * Fixing one surface coordinate yields a B-spline in the other parameter. Solve on
     * that curve to retain the boundary coordinates used by the alternating search.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} point Fixed 3D point.
     * @param {0|1} fixedAxis Use 0 for fixed U or 1 for fixed V and solve for the other coordinate.
     * @param {number} fixedValue Fixed surface parameter.
     * @param {number} seedVariable Initial variable parameter.
     * @param {number[]} variableBounds Allowed variable parameter bounds.
     * @param {object|null} [preparedIso=null] Optional exact iso-curve descriptor prepared by the caller.
     * @param {number} [parameterTolerance=1e-7] Requested projection precision in model units.
     * @param {boolean} [continuationOnly=false] Whether to try a local solve from the previous parameter before the global search.
     * @param {boolean} [computedProjectionOnly=false] Whether to return a null point when the search yields no candidate.
     * @returns {{parameter: number, point: number[]|null, gap?: number}} Parameter, Cartesian point if available and optional sampling gap.
     * @private
     */
    static #refineBsplineSurfaceIsoLineParameterWithCurveNewton(
        surface,
        point,
        fixedAxis,
        fixedValue,
        seedVariable,
        variableBounds,
        preparedIso = null,
        parameterTolerance = 1e-7,
        continuationOnly = false,
        computedProjectionOnly = false
    ) {
        const iso = preparedIso ?? BsplineIsoProjection.resolveIsoCurvePoles(surface, fixedAxis, fixedValue)
        if (!iso) {
            return {
                parameter: seedVariable,
                point: null
            }
        }

        if (typeof process !== 'undefined' && process.env?.DEBUG_ISO_CURVE_ROOT === '1' && !BsplineIsoProjection.#debuggedIsoCurves.has(iso)) {
            BsplineIsoProjection.#debuggedIsoCurves.add(iso)
            console.log(
                'ISO_CURVE_DATA',
                JSON.stringify({
                    fixedAxis,
                    fixedValue,
                    degree: iso.degree,
                    knotVector: iso.knotVector,
                    poles: iso.poles,
                    weights: iso.weights
                })
            )
        }
        const curve = {
            type: 'bspline_curve',
            degree: iso.degree,
            controlPoints: iso.poles,
            knotVector: iso.knotVector,
            weights: iso.weights,
            periodic: iso.periodic,
            domain: fixedAxis === 0 ? surface.vDomain : surface.uDomain
        }
        return BsplineIsoProjection.projectBsplineIsoCurve(
            curve,
            point,
            seedVariable,
            variableBounds,
            parameterTolerance,
            continuationOnly,
            computedProjectionOnly,
            StepMeshingScope.capturePrivateStepGeometryInput(surface)
        )
    }

    /**
     * Prepares a bounded B-spline from the control points of an isocurve.
     * The descriptor identity preserves the span polynomial cache. When the trim and
     * control data stay fixed, later calls can reuse both endpoint coordinates and
     * the continuation interval associated with the most recent precision.
     * @param {{degree: number, poles: number[][], knotVector: number[], weights: number[]|null, periodic: boolean}} isoCurve
     * Extracted control net and knot sequence.
     * @param {number[]} variableDomain Natural trim of the iso in its variable parameter.
     * @param {boolean} retain Whether the record is owned by a batch or a caller that never edits it.
     * @returns {import('./types.mjs').PreparedIsoCurve} Bounded curve with lazily computed endpoint and interval data.
     * @private
     */
    static #resolvePreparedIsoCurve(isoCurve, variableDomain, retain) {
        const first = variableDomain[0]
        const last = variableDomain[1]
        let prepared = retain ? BsplineIsoProjection.#preparedIsoCurves.get(isoCurve) : undefined
        if (!prepared || !Object.is(prepared.first, first) || !Object.is(prepared.last, last)) {
            prepared = {
                curve: {
                    type: 'bspline_curve',
                    degree: isoCurve.degree,
                    controlPoints: isoCurve.poles,
                    knotVector: isoCurve.knotVector,
                    weights: isoCurve.weights,
                    periodic: isoCurve.periodic,
                    domain: variableDomain
                },
                first,
                last,
                endpoints: [null, null],
                projectionContinuationTolerance: NaN,
                projectionContinuationBounds: null
            }
            if (retain) {
                BsplineIsoProjection.#preparedIsoCurves.set(isoCurve, prepared)
            }
        }
        return prepared
    }

    /**
     * Caches the point at one natural endpoint on the prepared isocurve.
     * Evaluating an exact trim parameter uses its adjacent span independently
     * of earlier span lookups. The retained array stays private to this module.
     * @param {import('./types.mjs').PreparedIsoCurve} prepared Prepared iso curve.
     * @param {0|1} endpointIndex `0` for the first and `1` for the last natural parameter.
     * @returns {number[]} Read-only endpoint in working coordinates.
     * @private
     */
    static #preparedIsoEndpoint(prepared, endpointIndex) {
        let endpoint = prepared.endpoints[endpointIndex]
        if (endpoint === null) {
            const domain = prepared.curve.domain
            endpoint = BsplineCurve.evaluateAdaptorPoint(prepared.curve, domain[endpointIndex], domain)
            prepared.endpoints[endpointIndex] = endpoint
        }
        return endpoint
    }

    /**
     * Continues a projection from the previous parameter and searches the full curve if the local solve fails.
     * Repeated calls at the same precision reuse the descriptor and extended search interval.
     * @param {object} surface B-spline support of the iso.
     * @param {number[]} point Fixed 3D point.
     * @param {0|1} fixedAxis Use 0 for fixed U or 1 for fixed V and solve for the other coordinate.
     * @param {number} fixedValue Fixed surface parameter.
     * @param {number} seedVariable Previous variable parameter of the walk.
     * @param {number[]} variableDomain Natural trim of the iso.
     * @param {object} isoCurve Extracted isocurve control net and knot sequence.
     * @param {import('./types.mjs').PreparedIsoCurve} prepared Bounded iso curve for `isoCurve`.
     * @param {number} parameterTolerance Requested projection precision in model units.
     * @returns {{parameter: number, point: number[]|null, gap?: number}} Parameter, Cartesian point if available and optional sampling gap.
     * @private
     */
    static #projectPreparedIsoContinuation(
        surface,
        point,
        fixedAxis,
        fixedValue,
        seedVariable,
        variableDomain,
        isoCurve,
        prepared,
        parameterTolerance
    ) {
        if (typeof process !== 'undefined' && process.env?.DEBUG_ISO_CURVE_ROOT === '1') {
            return BsplineIsoProjection.#refineBsplineSurfaceIsoLineParameterWithCurveNewton(
                surface,
                point,
                fixedAxis,
                fixedValue,
                seedVariable,
                variableDomain,
                isoCurve,
                parameterTolerance,
                true
            )
        }
        const curve = prepared.curve
        const privateInput = StepMeshingScope.capturePrivateStepGeometryInput(surface)
        if (!Object.is(prepared.projectionContinuationTolerance, parameterTolerance)) {
            prepared.projectionContinuationBounds = BsplineIsoProjection.#resolveProjectionContinuationBounds(curve, parameterTolerance)
            prepared.projectionContinuationTolerance = parameterTolerance
        }
        const projection = BsplineIsoProjection.#solveProjectionContinuation(
            curve,
            point,
            seedVariable,
            prepared.projectionContinuationBounds,
            parameterTolerance,
            privateInput
        )
        return (
            projection ??
            BsplineIsoProjection.projectBsplineIsoCurve(
                curve,
                point,
                seedVariable,
                variableDomain,
                parameterTolerance,
                false,
                false,
                privateInput
            )
        )
    }

    /**
     * Computes the local continuation interval. Closed curves retain their natural bounds.
     * Extend each end of an open curve by the parameter tolerance, capped at 10% of the domain length.
     * @param {object} curve Bounded iso curve with its natural trim in `domain`.
     * @param {number} parameterTolerance Requested projection precision in model units.
     * @returns {number[]} Read-only extended adaptor interval.
     * @private
     */
    static #resolveProjectionContinuationBounds(curve, parameterTolerance) {
        const domainSpan = Math.abs(curve.domain[1] - curve.domain[0])
        const closed = BsplineIsoProjection.#isClosedCurve(curve)
        const extension = closed
            ? 0
            : Math.min(BsplineCurveProjection.resolveCurveParameterResolution(curve, parameterTolerance), domainSpan * 0.1)
        return [curve.domain[0] - extension, curve.domain[1] + extension]
    }

    /**
     * Finds a local stationary point starting with an empty span cache. First- and second-order
     * evaluations share the same span history whether they use packed private data or separate arrays.
     * @param {object} curve Bounded iso curve.
     * @param {number[]} point Fixed 3D point.
     * @param {number} seedVariable Initial curve parameter.
     * @param {number[]} bounds Read-only extended parameter interval.
     * @param {number} parameterTolerance Requested projection precision in model units.
     * @param {object|null} privateInput STEP meshing lifetime of the iso, or null for foreign geometry.
     * @returns {{parameter: number, point: number[]|null}|null} Located extremum, or null when it fails.
     * @private
     */
    static #solveProjectionContinuation(curve, point, seedVariable, bounds, parameterTolerance, privateInput) {
        const history = { span: null }
        const evaluate = createPrivateProjectionDerivatives(curve, bounds, history, privateInput)
        const projection = BsplineCurveProjection.solveGeometricCurveLocalRoot(
            curve,
            point,
            seedVariable,
            bounds,
            parameterTolerance,
            bounds,
            history,
            evaluate
        )
        return projection ? { parameter: projection.parameter, point: projection.point } : null
    }

    /**
     * Tests closure at the natural endpoints of the spline basis. At a clamped end of a
     * nonperiodic curve, knot multiplicity degree + 1 makes the extreme pole the exact
     * endpoint. Evaluate the curve directly at all other ends.
     * @param {object} curve B-spline descriptor with expanded knots, poles, and optional weights.
     * @returns {boolean} Whether the squared 3D endpoint separation is at most machine epsilon.
     */
    static #isClosedCurve(curve) {
        const knots = curve.knotVector
        const firstParameter = knots[curve.degree]
        const lastParameter = knots[knots.length - 1 - curve.degree]
        const first = !curve.periodic && knots[0] === firstParameter
            ? curve.controlPoints[0]
            : BsplineCurve.evaluateParametricPosition(curve, firstParameter, { clampParameter: false })
        const last = !curve.periodic && knots[knots.length - 1] === lastParameter
            ? curve.controlPoints[curve.controlPoints.length - 1]
            : BsplineCurve.evaluateParametricPosition(curve, lastParameter, { clampParameter: false })
        return GeometryMath.pointDistanceSquared(first, last) <= Number.EPSILON
    }

    /**
     * Reports whether one B-spline iso line is geometrically closed.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {0|1} fixedAxis Fixed iso axis, `0` for U and `1` for V.
     * @param {number} fixedValue Fixed iso parameter.
     * @param {object|null} [fixedState=null] Optional basis values and knot span for the fixed coordinate.
     * @returns {boolean} Whether the endpoints lie within 1e-7 working units of each other.
     * @private
     */
    static #isBsplineSurfaceIsoCurveClosed(surface, fixedAxis, fixedValue, fixedState = null) {
        const variableDomain = fixedAxis === 0 ? surface.vDomain : surface.uDomain
        if (fixedState) {
            const fixedAxisName = fixedAxis === 0 ? 'u' : 'v'
            return (
                GeometryMath.pointDistanceSquared(
                    BsplineSurface.evaluatePointFromPreparedFixedAxis(surface, fixedAxisName, fixedState, variableDomain[0]),
                    BsplineSurface.evaluatePointFromPreparedFixedAxis(surface, fixedAxisName, fixedState, variableDomain[1])
                ) <= 1e-14
            )
        }
        const firstUv = fixedAxis === 0 ? [fixedValue, variableDomain[0]] : [variableDomain[0], fixedValue]
        const lastUv = fixedAxis === 0 ? [fixedValue, variableDomain[1]] : [variableDomain[1], fixedValue]
        return GeometryMath.pointDistanceSquared(BsplineSurface.evaluatePoint(surface, firstUv), BsplineSurface.evaluatePoint(surface, lastUv)) <= 1e-14
    }
}
