import { DegeneratePcurveSamples } from './revolution-interpolation.mjs'
import {
    EndpointCacheDependencies,
    SQUARED_LINEAR_COINCIDENCE_TOLERANCE,
    resolveBsplineSurfaceCornerProjection
} from './endpoints/endpoint-cache.mjs'
import { StraightPcurve } from './straight-pcurve.mjs'
import { BsplineBoundaryIso, checkProjectedEndpointLine } from './endpoints/line-check.mjs'
import { ProjectionCurveSamples, normalizeClosedProjectionWalk } from './extrusion-projection.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { ExactOperationGeometryKeys } from '../../../../brep/surfaces/analytic/exact-operation-geometry-keys.mjs'
import { StepGeometryScope } from '../../../../brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurface } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineSurfaceProjection } from '../../../../brep/surfaces/bspline/projection/surface-projection.mjs'
import { BsplineIsoProjection } from '../../../../brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import { PcurveInterpolation } from './pcurve-interpolation.mjs'
import { PcurveCache } from './cache/pcurve.mjs'
import { PcurveProjectionWalk } from './interpolation-band-matrix.mjs'
import { resolveBsplineSurfaceClosure } from '../../../../brep/surfaces/bspline/surface-domain.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { registerDerivedProjectionSupport } from '../../../../brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'

/** Advances a projected B-spline pcurve with contiguous parameter steps. */
export class BsplinePcurveWalk {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Samples one dense exact projected UV walk for a B-spline surface owner.
     *
     * Extrapolate the last two accepted samples as `2 * current - previous`.
     * This keeps the parameter-based projection on the same local branch throughout
     * the dense source-parameter lattice.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, reverseProjectionWalk?: boolean, endpointProjectionSeeds?: (number[]|null)[]}} [options={}] Projection options.
     * @returns {{parameter: number, uv: number[]}[]} Exact projected UV samples.
     */
    static sampleExactProjectedPcurveUvs(curve, surface, options = {}) {
        const workingGeometry = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, surface, options)
        // Keep the converted surface evaluator alive throughout the walk. Its grid
        // of surface points is independent of the target and can serve every projection.
        return withBsplineSurfaceEvaluationContext(workingGeometry.surface, () =>
            BsplinePcurveWalk.#sampleWorkingProjectedBsplineSurfaceCurveOnSurfaceUvs(
                curve,
                workingGeometry,
                options,
                null,
                null,
                BsplinePcurveWalk.#resolveSharedSamples(workingGeometry, options)
            )
        )
    }

    /**
     * Converts support poles to working units before evaluation. The source and scale
     * identify a reusable extrema grid. Each walk keeps a separate adaptor so its
     * active span history cannot affect another projection.
     * @param {object} surface Original B-spline support in document units.
     * @param {number} scale Positive STEP length factor for the working coordinate system.
     * @param {boolean} [independent=false] Request a separate evaluator identity for an analytic projection.
     * @returns {object} Converted support with read-only poles when the private transfer owns the conversion.
     * @internal
     */
    static resolveScaledProjectionSurface(surface, scale, independent = false) {
        /**
         * Multiplies every coordinate by the declared length factor, including a factor of one.
         * @returns {object} Fresh descriptor with an independent control net in working units.
         */
        const convert = () => ({
            ...surface,
            controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((component) => component * scale)))
        })
        if (independent && (!StepMeshingScope.getUnobservedGeometryState(surface) || ExactOperationGeometryKeys.supportKey(surface) === null)) {
            return convert()
        }
        // At unit scale the existing poles already have the required coordinates.
        // Reuse their exact key so different curve families share the extrema grid.
        if (independent && scale === 1) {
            return Object.freeze(StepGeometryScope.copyForIndependentEvaluation(surface))
        }
        const conversion = 'bspline-projection-working:' + scale
        const workingSurface = StepGeometryScope.resolveDerivedGeometry(surface, conversion, convert)
        const descriptor = independent ? Object.freeze({ ...workingSurface }) : workingSurface
        return registerDerivedProjectionSupport(surface, descriptor, conversion)
    }

    /**
     * Resolves the curve, surface, and tolerances used by stored-pcurve reconstruction.
     *
     * Scale the curve and surface control nets into model units before projection.
     * Scaling a point after blending the poles changes the order of rounding and
     * can alter a Delaunay decision near a cocircular tie. Scaling both nets first
     * preserves the dimensionless UV coordinates.
     *
     * @param {object} curve Source B-spline curve descriptor.
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options={}] Projection options in document units.
     * @returns {{curve: object, surface: object, options: object}} Working-unit projection inputs.
     * @internal
     */
    static resolveProjectedPcurveWorkingGeometry(curve, surface, options = {}) {
        const lengthUnitScale = Math.max(Number(options?.lengthUnitScale) || 1, 1e-12)
        // A STEP conversion factor can differ from one by a single ULP. Skipping
        // that multiplication changes projection residuals and can move a point
        // across a NURBS interval boundary.
        if (lengthUnitScale === 1) {
            return {
                curve,
                surface,
                options
            }
        }

        // Use the declared STEP factor for both control nets. The adjacent floating-point
        // value used to estimate mesh resolution shifts projected UVs by several ULPs.
        const workingUnitScale = lengthUnitScale
        const workingSurface = BsplinePcurveWalk.resolveScaledProjectionSurface(surface, workingUnitScale)

        return {
            curve: {
                ...curve,
                controlPoints: curve.controlPoints.map((point) => point.map((component) => component * workingUnitScale))
            },
            surface: workingSurface,
            options: {
                ...options,
                modelPrecision:
                    Number.isFinite(Number(options?.workingModelPrecision)) && Number(options.workingModelPrecision) > 0
                        ? Number(options.workingModelPrecision)
                        : Number.isFinite(Number(options?.modelPrecision))
                          ? Number(options.modelPrecision) * workingUnitScale
                          : options?.modelPrecision
            }
        }
    }

    /**
     * Builds one ordered interpolated stored pcurve for a B-spline surface owner.
     *
     * Project the dense sample sequence and interpolate a non-periodic cubic B-spline
     * in UV space. One knot per sample and two extra poles for endpoint tangents
     * preserve the boundary without least-squares smoothing.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {{modelPrecision?: number, debugEdgeId?: number}} [options={}] Projection options.
     * @returns {object|null} Interpolated stored pcurve analogue or `null`.
     */
    static buildInterpolatedProjectedPcurve(curve, surface, options = {}) {
        const workingGeometry = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, surface, options)
        return withBsplineSurfaceEvaluationContext(workingGeometry.surface, () =>
            BsplinePcurveWalk.#buildInterpolatedProjectedBsplineSurfaceCurveInScope(curve, surface, options, workingGeometry)
        )
    }

    /**
     * Repairs the periodic coordinates of four probes before accepting an endpoint chord.
     *
     * Project the endpoints and two nearby interior points independently. Center each
     * periodic coordinate around zero and unwrap jumps relative to the cached probe.
     * Even when a point returns to the same period, adding and subtracting the shift
     * can change the last bit of the final pole.
     *
     * @param {object|null|undefined} pcurve Projected pcurve carrying its four-probe state.
     * @param {object|null|undefined} surface Hosting B-spline surface descriptor.
     * @returns {number[][]|null} Corrected first and last UVs, or `null` without captured probe state.
     */
    static resolveProjectedBsplineSurfaceEndpointLineUvs(pcurve, surface) {
        const state = pcurve?.endpointLineProjectionState
        if (!Array.isArray(state?.probes) || state.probes.length !== 4) {
            return null
        }
        if (state.periodicityCorrected === true) {
            return [state.probes[0].slice(0, 2), state.probes[3].slice(0, 2)]
        }

        const probes = state.probes.map((uv) => uv?.slice(0, 2) ?? null)
        let savedProbeIndex = -1
        let savedUv = null
        if (Array.isArray(state?.endpointProjectionSeeds?.[0])) {
            savedProbeIndex = 0
            savedUv = state.endpointProjectionSeeds[0]
        }
        if (Array.isArray(state?.endpointProjectionSeeds?.[1])) {
            savedProbeIndex = 3
            savedUv = state.endpointProjectionSeeds[1]
        }

        const periodicAxes = [surface?.uPeriodic === true ? surface?.uDomain : null, surface?.vPeriodic === true ? surface?.vDomain : null]
        for (let axis = 0; axis < periodicAxes.length; axis += 1) {
            const domain = periodicAxes[axis]
            const period = Number(domain?.[1]) - Number(domain?.[0])
            if (!Number.isFinite(period) || period <= 0) {
                continue
            }
            BsplinePcurveWalk.unwrapEndpointProbes(probes, axis, period, savedProbeIndex, savedUv?.[axis] ?? 0)
        }

        return [probes[0], probes[3]]
    }

    /**
     * Corrects seam discontinuities along one UV axis.
     *
     * @param {number[][]} probes Four projected UV probes in source-parameter order.
     * @param {number} axis Coordinate axis, `0` for U or `1` for V.
     * @param {number} period Surface period.
     * @param {number} savedProbeIndex Cached endpoint probe index, or `-1` without a cache hit.
     * @param {number} savedParameter Cached endpoint coordinate.
     * @returns {boolean} Whether a periodic jump was corrected.
     * @internal
     */
    static unwrapEndpointProbes(probes, axis, period, savedProbeIndex, savedParameter) {
        let minimumParameter = 0
        let maximumParameter = period
        let referenceParameter = savedProbeIndex < 0 ? 0.5 * period : savedParameter
        const referenceProbeIndex = savedProbeIndex < 0 ? 0 : savedProbeIndex

        if (savedProbeIndex >= 0) {
            while (minimumParameter > referenceParameter) {
                minimumParameter -= period
                maximumParameter -= period
            }
            while (maximumParameter < referenceParameter) {
                minimumParameter += period
                maximumParameter += period
            }
        }

        const parameterResolution = 1e-9
        let fixedIsoParameter = minimumParameter
        const isIsoLine =
            maximumParameter - referenceParameter < parameterResolution || referenceParameter - minimumParameter < parameterResolution
        if (isIsoLine) {
            fixedIsoParameter = referenceParameter
        }

        for (const probe of probes) {
            let parameter = probe[axis]
            const midpoint = 0.5 * (minimumParameter + maximumParameter)
            const difference = parameter - midpoint
            const absoluteDifference = Math.abs(difference)
            if (absoluteDifference > 0.5 * period && period >= 1e-100) {
                parameter += (difference > 0 ? -period : period) * Math.floor(absoluteDifference / period + 0.5)
            }

            if (isIsoLine) {
                if (maximumParameter - parameter < parameterResolution || parameter - minimumParameter < parameterResolution) {
                    parameter = fixedIsoParameter
                }
            } else {
                if (maximumParameter - parameter < parameterResolution) {
                    parameter = maximumParameter
                }
                if (parameter - minimumParameter < parameterResolution) {
                    parameter = minimumParameter
                }
            }
            probe[axis] = parameter
        }

        let hasJump = false
        let previousDifference = 0
        let differenceSignProduct = 1
        for (let index = 0; index < 3; index += 1) {
            const difference = probes[index + 1][axis] - probes[index][axis]
            if (difference < -parameterResolution) {
                differenceSignProduct *= -1
            }
            if (difference * previousDifference < -parameterResolution) {
                hasJump = true
            }
            previousDifference = difference
        }

        if (!hasJump) {
            return false
        }

        if (differenceSignProduct > 0) {
            for (let index = referenceProbeIndex; index > 0; index -= 1) {
                if (probes[index][axis] > probes[index - 1][axis]) {
                    probes[index - 1][axis] += period
                }
            }
            for (let index = referenceProbeIndex; index < 3; index += 1) {
                if (probes[index][axis] < probes[index + 1][axis]) {
                    probes[index + 1][axis] -= period
                }
            }
        } else {
            for (let index = referenceProbeIndex; index > 0; index -= 1) {
                if (probes[index][axis] < probes[index - 1][axis]) {
                    probes[index - 1][axis] -= period
                }
            }
            for (let index = referenceProbeIndex; index < 3; index += 1) {
                if (probes[index][axis] > probes[index + 1][axis]) {
                    probes[index + 1][axis] += period
                }
            }
        }

        return true
    }

    /**
     * Resolves the exact boundary-iso projection walk for one generated pcurve.
     *
     * Test each of the four surface boundaries within the linear tolerance. If every
     * sample lies on the same isoline, project onto its 3D curve to obtain the varying
     * coordinate. Keep the fixed coordinate exact before cubic interpolation.
     *
     * @param {object} curve Source B-spline curve descriptor.
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {{parameter: number, uv: number[]}[]} projectedSamples Projection-lattice samples.
     * @param {{lengthUnitScale?: number}} [options={}] Projection options in document units.
     * @returns {{parameter: number, uv: number[]}[]|null} Exact boundary-iso samples or `null` when no boundary iso owns the curve.
     */
    static resolveBoundaryIsoProjectedSamples(curve, surface, projectedSamples, options = {}) {
        if (surface?.type !== 'bspline_surface' || projectedSamples.length < 2) {
            return null
        }

        const workingGeometry = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, surface, options)
        const debug = typeof process !== 'undefined' && process.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(options.debugEdgeId ?? '')
        const observe = debug ? (candidate, endpointDistance, [firstProjection, lastProjection]) => {
            const projectedBranchDistance =
                Math.abs(projectedSamples[0].uv[candidate.fixedAxis] - candidate.fixedValue) +
                Math.abs(projectedSamples[projectedSamples.length - 1].uv[candidate.fixedAxis] - candidate.fixedValue)
            console.error('DEBUG_BOUNDARY_ISO_CANDIDATE', JSON.stringify({
                candidate, endpointDistance, projectedBranchDistance, firstProjection, lastProjection
            }))
        } : null
        const parameters = [projectedSamples[0].parameter, projectedSamples[projectedSamples.length - 1].parameter]
        const trace = Boolean(options.onNewtonTrace || options.onProjectionResult || PcurveCache.isProjectionTracing())
        const state = BsplineBoundaryIso.resolveIsoState(workingGeometry.curve, workingGeometry.surface, parameters, trace, observe)
        return state.candidate ? BsplinePcurveWalk.#sampleBoundaryIso(workingGeometry, projectedSamples, state.candidate) : null
    }

    /**
     * Samples the walk inside the working surface's reusable evaluation scope.
     * @param {object} curve Source curve providing the parameter interval and knot structure.
     * @param {object} workingGeometry Converted curve, surface, and projection settings.
     * @param {object} options Original projection options and endpoint hints.
     * @param {object|null} [preparedEndpointLineState=null] Existing line fitting probes after a rejected straight candidate.
     * @param {(number[]|null)[]|null} [preparedIsoEndpoints=null] Boundary results from the same pcurve construction operation.
     * @param {{parameter: number, point: number[]}[]|null} [sharedSamples=null] Read-only working 3D curve lattice from
     * {@link BsplinePcurveWalk.#resolveSharedSamples}, indexed like the walk's stations, or null to evaluate each point.
     * @returns {{parameter: number, uv: number[]}[]} Retained surface projection samples.
     */
    static #sampleWorkingProjectedBsplineSurfaceCurveOnSurfaceUvs(
        curve,
        workingGeometry,
        options,
        preparedEndpointLineState = null,
        preparedIsoEndpoints = null,
        sharedSamples = null
    ) {
        const [domainStart, domainEnd] = curve.domain?.slice?.() ?? [0, 0]
        const domainLength = domainEnd - domainStart
        if (!Number.isFinite(domainLength) || Math.abs(domainLength) < 1e-9) {
            return []
        }

        const sampleCount = ProjectionCurveSamples.resolveOrderedSampleCount(curve)
        const parameterStep = domainLength / (sampleCount - 1)
        const workingCurve = workingGeometry.curve
        const lattice = sharedSamples?.length === sampleCount ? sharedSamples : null
        const workingSurface = workingGeometry.surface
        const debugProjectionCalls = typeof process !== 'undefined' && process?.env?.DEBUG_RATIONAL_REPLAY_FACE_ID ? [] : null
        const workingOptions = debugProjectionCalls
            ? {
                  ...workingGeometry.options,
                  /**
                   * Records a Newton iteration for diagnostics in projection order.
                   * @param {object} trace Diagnostic record supplied by the point projector.
                   * @returns {void} Appends the record to the current walk's trace.
                   */
                  onNewtonTrace(trace) {
                      debugProjectionCalls.push(trace)
                  }
              }
            : workingGeometry.options
        const endpointLineState =
            preparedEndpointLineState ??
            BsplinePcurveWalk.#resolveProjectedBsplineSurfaceEndpointLineState(
                workingSurface,
                workingCurve,
                sampleCount,
                parameterStep,
                workingOptions,
                lattice
            )
        const boundaryIsoEndpoints = preparedIsoEndpoints ?? BsplineBoundaryIso.resolveIsoEndpoints(
            workingCurve,
            workingSurface,
            Boolean(workingOptions.onNewtonTrace || workingOptions.onProjectionResult || PcurveCache.isProjectionTracing())
        )
        const samples = Array(sampleCount)
        const debugWalkStates = debugProjectionCalls ? [] : null
        let seedUv = null
        let previousAcceptedUv = null
        // Reusing the chord endpoint preserves the last independent projection gap.
        // A boundary isoline or a newly projected endpoint starts at model precision.
        const firstWalkEndpoint = options?.reverseProjectionWalk === true ? 1 : 0
        let projectionGap =
            boundaryIsoEndpoints[firstWalkEndpoint] || endpointLineState.recompute
                ? Number(workingOptions.modelPrecision) || 1e-7
                : endpointLineState.lastProbeGap
        /**
         * Retains the gap of the latest projection; the next sample derives its precision from it.
         * One callback serves every sample because it only writes the walk-wide `projectionGap`.
         * @param {{gap?: number}|null|undefined} result Projection result reported by the walk.
         * @returns {void}
         */
        const onProjectionResult = (result) => {
            if (Number.isFinite(result?.gap)) {
                projectionGap = result.gap
            }
        }
        // One options record serves the whole walk; only its maximum precision changes per sample.
        // The projectors read these fields on entry and copy what they keep into their own records,
        // so no earlier sample observes a later precision.
        const walkOptions = { ...workingOptions, maxPrecision: 0, onProjectionResult }
        for (let walkIndex = 0; walkIndex < sampleCount; walkIndex += 1) {
            const sampleIndex = options?.reverseProjectionWalk === true ? sampleCount - walkIndex - 1 : walkIndex
            const parameter =
                sampleIndex === 0 ? domainStart : sampleIndex === sampleCount - 1 ? domainEnd : domainStart + sampleIndex * parameterStep
            const curvePoint = lattice ? lattice[sampleIndex].point : BsplineCurve.evaluateParametricPosition(workingCurve, parameter)
            const endpointSeedUv =
                sampleIndex === 0
                    ? options?.endpointProjectionSeeds?.[0]
                    : sampleIndex === sampleCount - 1
                      ? options?.endpointProjectionSeeds?.[1]
                      : null
            const endpointLineUv =
                sampleIndex === 0
                    ? (boundaryIsoEndpoints[0] ?? (endpointLineState.recompute ? null : endpointLineState.firstUv))
                    : sampleIndex === sampleCount - 1
                      ? (boundaryIsoEndpoints[1] ?? (endpointLineState.recompute ? null : endpointLineState.lastUv))
                      : null
            // The incoming seed is copied for the debug walk states alone.
            const incomingSeedUv = debugWalkStates ? (seedUv?.slice?.() ?? null) : null
            // For a recomputed endpoint cache hit, add the previous gap to the linear
            // tolerance. Multiply that gap by 1000 only for interior continuation.
            walkOptions.maxPrecision = 1e-7 + (sampleIndex === 0 || sampleIndex === sampleCount - 1 ? 1 : 1000) * projectionGap
            seedUv = endpointLineUv
                ? endpointLineUv.slice()
                : sampleIndex === 0 || sampleIndex === sampleCount - 1
                  ? Array.isArray(endpointSeedUv)
                      ? PcurveProjectionWalk.resolveWalkUv(
                            workingSurface,
                            workingCurve,
                            parameter,
                            curvePoint,
                            endpointSeedUv,
                            walkOptions
                        )
                      : BsplinePcurveWalk.#resolveProjectedBsplineSurfaceCurveOnSurfaceInitialUv(workingSurface, workingCurve, parameter, curvePoint, walkOptions)
                  : PcurveProjectionWalk.resolveWalkUv(workingSurface, workingCurve, parameter, curvePoint, seedUv, walkOptions)
            if (!endpointLineUv && (sampleIndex === 0 || sampleIndex === sampleCount - 1)) {
                projectionGap = BsplinePcurveWalk.#projectedBsplineSurfacePointGap(workingSurface, curvePoint, seedUv)
            }
            if (
                typeof process !== 'undefined' &&
                process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(options?.debugEdgeId ?? '') &&
                (sampleIndex === 0 || sampleIndex === sampleCount - 1)
            ) {
                console.error(
                    'DEBUG_PROJECTED_PCURVE_ENDPOINT_WALK',
                    JSON.stringify({
                        sampleIndex,
                        walkIndex,
                        reverseProjectionWalk: options?.reverseProjectionWalk === true,
                        endpointSeedUv,
                        resolvedUv: seedUv
                    })
                )
            }
            const sample = { parameter, uv: seedUv }
            if (typeof process !== 'undefined' && process?.env?.DEBUG_RATIONAL_REPLAY_FACE_ID) {
                sample.point = curvePoint
            }
            samples[sampleIndex] = sample
            debugWalkStates?.push({
                sampleIndex,
                incomingSeedUv,
                endpointLineUv: endpointLineUv?.slice?.() ?? null,
                resolvedUv: seedUv.slice(),
                projectionGap,
                maxPrecision: walkOptions.maxPrecision
            })
            const nextSeedUv = PcurveProjectionWalk.projectContinuationUv(previousAcceptedUv, seedUv)
            previousAcceptedUv = seedUv
            seedUv = nextSeedUv
        }

        DegeneratePcurveSamples.projectSamples(workingSurface, workingCurve, samples, workingOptions)
        const normalizedSamples = BsplinePcurveWalk.#continueAcrossSeams({ ...workingGeometry, options: workingOptions }, samples, {
            // A boundary isoline can supply the first endpoint before the endpoint cache
            // is consulted. Recenter the entire sequence in that case.
            firstEndpointFromCache: boundaryIsoEndpoints[0] == null && endpointLineState.firstEndpointFromCache,
            cachedFirstUv: options?.endpointProjectionSeeds?.[0]
        })
        Object.defineProperty(normalizedSamples, 'endpointLineProjectionState', {
            configurable: true,
            value: {
                probes: endpointLineState.probes.map((uv) => uv?.slice() ?? null),
                endpointProjectionSeeds: options?.endpointProjectionSeeds?.map((uv) => (Array.isArray(uv) ? uv.slice(0, 2) : null)) ?? [
                    null,
                    null
                ]
            }
        })
        if (debugProjectionCalls) {
            normalizedSamples.debugProjectionCalls = debugProjectionCalls
            normalizedSamples.debugWalkStates = debugWalkStates
        }
        return normalizedSamples
    }

    /**
     * Continues a projected curve in the next turn where it crosses the seam of a closed surface.
     * @param {{curve: object, surface: object, options: object}} workingGeometry Curve, surface and projection settings in working units.
     * @param {{parameter: number, uv: number[]}[]} samples Projected stations along the curve.
     * @param {{firstEndpointFromCache?: boolean, cachedFirstUv?: number[]|null}} [start={}] How an earlier edge determines the first turn.
     * @returns {{parameter: number, uv: number[]}[]} Copied stations without jumps, with a midpoint where a step is ambiguous.
     */
    static #continueAcrossSeams({ curve, surface, options }, samples, start = {}) {
        return normalizeClosedProjectionWalk(surface, samples, {
            ...options,
            ...start,
            /**
             * Evaluates the 3D midpoint of an interval spanning a UV jump.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ position at the requested parameter.
             */
            evaluatePoint(parameter) {
                return BsplineCurve.evaluateParametricPosition(curve, parameter)
            },
            /**
             * Applies point-to-surface projection for an independent midpoint.
             * @param {number[]} point Point on the curve.
             * @returns {number[]} Surface parameters of the point.
             */
            projectPoint(point) {
                return BsplineSurfaceProjection.projectPointToSurface(surface, point, null, { precision: options.modelPrecision })
            }
        })
    }

    /**
     * Applies the line fitting endpoint preparation that precedes pcurve approximation.
     *
     * Independently projects the first and last source points, plus two interior probes on
     * periodic supports, repairs their representatives around an endpoint-cache hit, and retains the repaired endpoint
     * UVs when the straight pcurve candidate is rejected. Its final periodic-axis decision can
     * request independent endpoint projections instead; otherwise the repaired probes seed the walk.
     *
     * @param {object} surface Hosting B-spline surface in working units.
     * @param {object} curve Source B-spline curve in working units.
     * @param {number} sampleCount Dense point count.
     * @param {number} parameterStep Uniform source-parameter step.
     * @param {{endpointProjectionSeeds?: (number[]|null)[], endpointProjectionCache?: {point: number[], uv: number[]}[],
     *     modelPrecision?: number}} [options={}] Ordered cache and fallback endpoint hints in the working coordinate system.
     * @param {{parameter: number, point: number[]}[]|null} [lattice=null] Read-only working 3D curve lattice with `sampleCount`
     * stations, or null to evaluate the probe points here.
     * @returns {{firstUv: number[], lastUv: number[], lastProbeGap: number, recompute: boolean,
     *     firstEndpointFromCache: boolean, probes: (number[]|null)[]}} Prepared probes and continuation state.
     * @private
     */
    static #resolveProjectedBsplineSurfaceEndpointLineState(
        surface,
        curve,
        sampleCount,
        parameterStep,
        options = {},
        lattice = null
    ) {
        const [domainStart, domainEnd] = curve.domain?.slice?.() ?? [0, 0]
        const sampleIndexes = [0, 1, sampleCount - 2, sampleCount - 1]
        const probes = [null, null, null, null]
        let lastProbeGap = 0
        const endpointSeeds = options.endpointProjectionSeeds
        let savedProbeIndex = -1
        let savedUv = null
        // Reset tolerances above one to the linear tolerance. Each cached probe
        // uses the resulting tolerance as its maximum permitted projection gap.
        const requestedTolerance = Number(options.modelPrecision) || 1e-7
        const tolerance = requestedTolerance * requestedTolerance > 1 ? 1e-7 : requestedTolerance
        const probeOptions = { ...options, modelPrecision: tolerance, maxPrecision: tolerance }
        let cacheToleranceSquared = Math.max(tolerance * tolerance, SQUARED_LINEAR_COINCIDENCE_TOLERANCE)
        // Project the endpoints first. Only periodic axes need the two additional
        // interior probes and their independent extrema searches.
        const probeOrder = surface.uPeriodic === true || surface.vPeriodic === true ? [0, 3, 1, 2] : [0, 3]
        for (const probeIndex of probeOrder) {
            const sampleIndex = sampleIndexes[probeIndex]
            const parameter =
                sampleIndex === 0 ? domainStart : sampleIndex === sampleCount - 1 ? domainEnd : domainStart + sampleIndex * parameterStep
            const point = lattice ? lattice[sampleIndex].point : BsplineCurve.evaluateParametricPosition(curve, parameter)
            const cached = options.endpointProjectionCache?.find(
                (entry) => point.reduce((sum, value, axis) => sum + (value - entry.point[axis]) ** 2, 0) < cacheToleranceSquared
            )
            // The interior probes also search the endpoint cache. The last matching
            // probe selects the period for the entire pcurve.
            const seedIndex = probeIndex === 0 ? 0 : probeIndex === 3 ? 1 : null
            const seed = seedIndex === null ? null : endpointSeeds?.[seedIndex]
            EndpointCacheDependencies.recordCacheRead(point, cacheToleranceSquared, cached, seedIndex, seed)
            const endpointSeed = cached ? cached.uv : seed
            if (Array.isArray(endpointSeed)) {
                savedProbeIndex = probeIndex
                savedUv = endpointSeed
            }
            // Check clamped corner poles even after a cache hit. Refining a cached UV
            // instead of starting at an exact corner can change all later seeds.
            const projectionSeed = resolveBsplineSurfaceCornerProjection(surface, point, Math.sqrt(cacheToleranceSquared)) ?? endpointSeed
            probes[probeIndex] = Array.isArray(projectionSeed)
                ? PcurveProjectionWalk.resolveWalkUv(surface, curve, parameter, point, projectionSeed, probeOptions)
                : BsplinePcurveWalk.#resolveProjectedBsplineSurfaceCurveOnSurfaceInitialUv(surface, curve, parameter, point, probeOptions)
            lastProbeGap = BsplinePcurveWalk.#projectedBsplineSurfacePointGap(surface, point, probes[probeIndex])
            cacheToleranceSquared = Math.max(cacheToleranceSquared, lastProbeGap * lastProbeGap)
        }

        const periodicAxes = [surface?.uPeriodic === true ? surface.uDomain : null, surface?.vPeriodic === true ? surface.vDomain : null]
        let recompute = false
        for (let axis = 0; axis < periodicAxes.length; axis += 1) {
            const domain = periodicAxes[axis]
            const period = Number(domain?.[1]) - Number(domain?.[0])
            if (!Number.isFinite(period) || period <= 0) {
                continue
            }
            // Each periodic axis replaces the previous decision. The last axis controls recomputation.
            recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, axis, period, savedProbeIndex, savedUv?.[axis] ?? 0)
        }

        // The continuation walk needs the projector gap at its last actual probe.
        // Periodic adjustment only changes representatives and performs no projection.
        return {
            firstUv: probes[0].slice(),
            lastUv: probes[3].slice(),
            lastProbeGap,
            recompute,
            firstEndpointFromCache: Array.isArray(options?.endpointProjectionSeeds?.[0]),
            // Keep the raw endpoint projections until the boundary test. It rejects
            // an isoline when the two endpoints would have the same parameter.
            probes: probes.map((uv) => uv?.slice() ?? null)
        }
    }

    /**
     * Measures the projection gap retained by surface analysis after an endpoint probe.
     *
     * @param {object} surface Hosting B-spline surface.
     * @param {number[]} point Projected 3D point.
     * @param {number[]} uv Projected surface parameters.
     * @returns {number} Euclidean projection gap.
     * @private
     */
    static #projectedBsplineSurfacePointGap(surface, point, uv) {
        const surfacePoint = BsplineSurface.evaluatePoint(surface, uv, BsplinePcurveWalk.#UNCLAMPED_SURFACE_VALUE)
        return Math.hypot(point[0] - surfacePoint[0], point[1] - surfacePoint[1], point[2] - surfacePoint[2])
    }

    /**
     * Resolves the first endpoint used by a projected pcurve walk.
     *
     * On non-periodic boundaries, preserve projection residuals until the whole-curve
     * isoline test succeeds. Periodic axes use the seam selected by the wire traversal.
     *
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {object} curve Source B-spline curve descriptor.
     * @param {number} parameter Source curve parameter.
     * @param {number[]} point Source-curve endpoint.
     * @param {{modelPrecision?: number, preferLowerPeriodicSeam?: boolean, preferUpperPeriodicSeam?: boolean}} [options={}] Projection options.
     * @returns {number[]} Initial face-local UV.
     * @private
     */
    static #resolveProjectedBsplineSurfaceCurveOnSurfaceInitialUv(surface, curve, parameter, point, options = {}) {
        const cachedCornerUv = resolveBsplineSurfaceCornerProjection(surface, point, options?.modelPrecision)
        if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(options?.debugEdgeId ?? '')) {
            const corners = [
                surface.controlPoints?.[0]?.[0],
                surface.controlPoints?.[0]?.at?.(-1),
                surface.controlPoints?.at?.(-1)?.[0],
                surface.controlPoints?.at?.(-1)?.at?.(-1)
            ]
            console.error(
                'DEBUG_PROJECTED_PCURVE_CORNER',
                JSON.stringify({
                    point,
                    cachedCornerUv,
                    modelPrecision: options?.modelPrecision ?? null,
                    uDegree: surface?.uDegree ?? null,
                    vDegree: surface?.vDegree ?? null,
                    uMultiplicities: surface?.uMultiplicities ?? null,
                    vMultiplicities: surface?.vMultiplicities ?? null,
                    uDomain: surface?.uDomain ?? null,
                    vDomain: surface?.vDomain ?? null,
                    corners: corners.map((corner) => ({
                        point: corner ?? null,
                        distanceSquared: Array.isArray(corner)
                            ? (corner[0] - point[0]) ** 2 + (corner[1] - point[1]) ** 2 + (corner[2] - point[2]) ** 2
                            : null
                    }))
                })
            )
        }
        if (cachedCornerUv) {
            return PcurveProjectionWalk.resolveWalkUv(surface, curve, parameter, point, cachedCornerUv, options)
        }

        const uv = BsplineSurfaceProjection.projectPointToSurface(surface, point, null, {
            precision: options?.modelPrecision
        })
        // Retain the projected coordinate even near a periodic boundary. Wire repair
        // can later shift the entire wire by whole periods.
        return uv
    }

    /**
     * Checks line fitting before projecting the dense interpolation walk, retaining rejected probes for the fallback.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {{ modelPrecision?: number, debugEdgeId?: number }} options Optional overrides for this operation.
     * @param {{ curve: object, surface: object, options: object }} workingGeometry Input working geometry supplying surface, `curve`, `options`.
     * @returns {unknown} Value produced by the current interpolated projected B-spline surface curve in scope.
     */
    static #buildInterpolatedProjectedBsplineSurfaceCurveInScope(curve, surface, options, workingGeometry) {
        const [firstParameter, lastParameter] = curve.domain?.slice?.() ?? [0, 0]
        const span = lastParameter - firstParameter
        if (!Number.isFinite(span) || Math.abs(span) < 1e-9) {
            return null
        }
        const sampleCount = ProjectionCurveSamples.resolveOrderedSampleCount(curve)
        const sharedSamples = BsplinePcurveWalk.#resolveSharedSamples(workingGeometry, options)
        const lattice = sharedSamples?.length === sampleCount ? sharedSamples : null
        const preparedEndpointLineState = BsplinePcurveWalk.#resolveProjectedBsplineSurfaceEndpointLineState(
            workingGeometry.surface,
            workingGeometry.curve,
            sampleCount,
            span / (sampleCount - 1),
            workingGeometry.options,
            lattice
        )
        const endpointLineState = {
            probes: preparedEndpointLineState.probes.map((uv) => uv?.slice() ?? null),
            // The four probes already include the seam correction. Repeating it can
            // reverse a chord that begins at the upper seam.
            periodicityCorrected: true,
            endpointProjectionSeeds: options?.endpointProjectionSeeds?.map((uv) => (Array.isArray(uv) ? uv.slice(0, 2) : null)) ?? [null, null]
        }
        const endpointLineUvs = BsplinePcurveWalk.resolveProjectedBsplineSurfaceEndpointLineUvs(
            { endpointLineProjectionState: endpointLineState },
            surface
        )
        if (endpointLineUvs) {
            const [firstUv, lastUv] = endpointLineUvs
            const projectionOptions = { ...options, modelPrecision: options.repairPrecision ?? options.modelPrecision }
            // The chord test clamps its scale to at least 1e-12. Reuse the shared
            // lattice only if that clamp leaves the requested scale unchanged.
            const requestedScale = Number(options?.lengthUnitScale) || 1
            const lineSamples = lattice && Math.max(requestedScale, 1e-12) === requestedScale ? lattice : null
            if (
                checkProjectedEndpointLine(
                    curve,
                    surface,
                    firstUv,
                    lastUv,
                    firstParameter,
                    lastParameter,
                    projectionOptions,
                    lineSamples
                ).accepted
            ) {
                // All boundary samplers test the straight chord before trying an isoline
                // or interpolating a cubic.
                const pcurve = StraightPcurve.buildOrderedPcurve(firstUv, lastUv, firstParameter, lastParameter)
                Object.defineProperty(pcurve, 'endpointLineProjectionState', {
                    configurable: true,
                    value: {
                        ...endpointLineState,
                        periodicityCorrected: true,
                        probes: [firstUv, endpointLineState.probes[1], endpointLineState.probes[2], lastUv]
                    }
                })
                return pcurve
            }
        }
        // After rejecting the chord, try the boundary isolines before continuing
        // the general projection. Keep the selected boundary and its endpoint UVs.
        const trace = Boolean(options.onNewtonTrace || options.onProjectionResult || PcurveCache.isProjectionTracing())
        const isoState = BsplineBoundaryIso.resolveIsoState(workingGeometry.curve, workingGeometry.surface, curve.domain, trace)
        let projectedSamples = null
        let computedIsoSamples = null
        if (isoState.candidate && !trace) {
            const step = span / (sampleCount - 1)
            const stations = Array.from({ length: sampleCount }, (_, index) => ({
                parameter: index === 0 ? firstParameter : index === sampleCount - 1 ? lastParameter : firstParameter + index * step
            }))
            computedIsoSamples = BsplinePcurveWalk.#sampleBoundaryIso(workingGeometry, stations, isoState.candidate, lattice)
        }
        if (!computedIsoSamples) {
            projectedSamples = BsplinePcurveWalk.#sampleWorkingProjectedBsplineSurfaceCurveOnSurfaceUvs(
                curve,
                workingGeometry,
                options,
                preparedEndpointLineState,
                isoState.endpoints,
                lattice
            )
            if (trace) {
                // An observer may inspect or mutate the geometry during the general walk.
                computedIsoSamples = BsplinePcurveWalk.resolveBoundaryIsoProjectedSamples(curve, surface, projectedSamples, options)
            }
        }
        const interpolationSamples = computedIsoSamples ?? projectedSamples
        const pcurve = PcurveInterpolation.buildInterpolatedFromSamples(curve, interpolationSamples)
        if (pcurve && interpolationSamples.length >= 2) {
            Object.defineProperty(pcurve, 'endpointLineProjectionState', {
                configurable: true,
                value: projectedSamples?.endpointLineProjectionState ?? {
                    probes: endpointLineState.probes,
                    endpointProjectionSeeds: endpointLineState.endpointProjectionSeeds
                }
            })
        }
        if (pcurve && typeof process !== 'undefined' && process?.env?.DEBUG_RATIONAL_REPLAY_FACE_ID) {
            pcurve.debugEndpointProjectionSeeds = options?.endpointProjectionSeeds?.map((uv) => (Array.isArray(uv) ? uv.slice() : null)) ?? null
        }
        if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(options?.debugEdgeId ?? '')) {
            console.log(
                '[projected-pcurve-debug]',
                JSON.stringify({
                    edgeId: options?.debugEdgeId ?? null,
                    projectedSamples,
                    debugProjectionCalls: projectedSamples.debugProjectionCalls ?? null,
                    usedIsoSamples: computedIsoSamples !== null,
                    interpolationSamples,
                    pcurve
                })
            )
        }
        return pcurve
    }

    /**
     * Shares the working 3D lattice between the chord test, boundary isoline test and interpolation.
     * Observed projections keep their per-consumer evaluations, so an observer that receives a point
     * can never alter what a later consumer reads.
     * @param {{curve: object}} workingGeometry Working geometry of this projection.
     * @param {{onNewtonTrace?: Function, onProjectionResult?: Function}} options Original projection options.
     * @returns {{parameter: number, point: number[]}[]|null} Read-only shared lattice, or null to evaluate per consumer.
     * @private
     */
    static #resolveSharedSamples(workingGeometry, options) {
        if (options?.onNewtonTrace || options?.onProjectionResult || PcurveCache.isProjectionTracing()) {
            return null
        }
        if (typeof process !== 'undefined' && (process.env?.DEBUG_RATIONAL_REPLAY_FACE_ID || process.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID)) {
            return null
        }
        return ProjectionCurveSamples.sampleSharedBoundary(workingGeometry.curve)
    }

    /**
     * Evaluates the selected iso at the ordered source stations using the retained endpoint parameters.
     * @param {object} workingGeometry Curve, surface and tolerances in working units.
     * @param {object[]} projectedSamples Source stations, with optional trace records.
     * @param {object} bestCandidate Boundary selected by the summed endpoint distance.
     * @param {{parameter: number, point: number[]}[]|null} [lattice=null] Read-only working 3D curve lattice whose stations
     * are exactly `projectedSamples`, or null to evaluate the source points here.
     * @returns {object[]|null} Fixed-axis interpolation stations, or null if any interior point rejects the iso.
     */
    static #sampleBoundaryIso(workingGeometry, projectedSamples, bestCandidate, lattice = null) {
        const workingCurve = workingGeometry.curve
        const workingSurface = workingGeometry.surface
        const coincidenceTolerance = 1e-7
        const squaredCoincidenceTolerance = coincidenceTolerance * coincidenceTolerance
        const isoSamples = []
        const variableAxis = bestCandidate.fixedAxis === 0 ? 1 : 0
        const variableDomain = variableAxis === 0 ? workingSurface.uDomain : workingSurface.vDomain
        // Check whether the source parameters agree directly with the boundary
        // isoline in either direction. Both endpoints must have matched exactly.
        const iso = BsplineIsoProjection.resolveIsoCurvePoles(workingSurface, bestCandidate.fixedAxis, bestCandidate.fixedValue)
        const isoCurve = { type: 'bspline_curve', ...iso, controlPoints: iso.poles, domain: variableDomain }
        const forward = bestCandidate.lastProjection.uv[variableAxis] > bestCandidate.firstProjection.uv[variableAxis]
        const isoParameters = projectedSamples.map((sample) =>
            forward ? sample.parameter : variableDomain[0] + variableDomain[1] - sample.parameter
        )
        const alignedCurveParameters =
            bestCandidate.firstProjection.endpoint &&
            bestCandidate.lastProjection.endpoint &&
            projectedSamples.slice(1, -1).every((sample, index) => {
                const point = lattice ? lattice[index + 1].point : BsplineCurve.evaluateParametricPosition(workingCurve, sample.parameter)
                const isoPoint = BsplineCurve.evaluateParametricPosition(isoCurve, isoParameters[index + 1])
                const offset = point.map((value, axis) => value - isoPoint[axis])
                return offset[0] * offset[0] + offset[1] * offset[1] + offset[2] * offset[2] <= squaredCoincidenceTolerance
            })
        let previousVariable = bestCandidate.firstProjection.uv[variableAxis]
        for (let sampleIndex = 0; sampleIndex < projectedSamples.length; sampleIndex += 1) {
            const sample = projectedSamples[sampleIndex]
            if (alignedCurveParameters) {
                const parameter = isoParameters[sampleIndex]
                isoSamples.push({
                    ...sample,
                    uv: bestCandidate.fixedAxis === 0 ? [bestCandidate.fixedValue, parameter] : [parameter, bestCandidate.fixedValue]
                })
                continue
            }
            const point = lattice ? lattice[sampleIndex].point : BsplineCurve.evaluateParametricPosition(workingCurve, sample.parameter)
            const projection =
                sampleIndex === 0
                    ? bestCandidate.firstProjection
                    : sampleIndex === projectedSamples.length - 1
                      ? bestCandidate.lastProjection
                      : BsplineIsoProjection.projectPointToIsoLine(
                            workingSurface,
                            point,
                            bestCandidate.fixedAxis,
                            bestCandidate.fixedValue,
                            {
                                precision: coincidenceTolerance,
                                extendBounds: false,
                                seedVariable: previousVariable,
                                // The extracted isoline stays read-only throughout the walk.
                                preparedIso: iso
                            }
                        )
            if (projection.distance > squaredCoincidenceTolerance) {
                return null
            }
            previousVariable = projection.uv[variableAxis]
            isoSamples.push({
                ...sample,
                uv: projection.uv
            })
        }

        // Test closure at model precision after length conversion. STEP flags
        // alone cannot establish geometric closure in working units.
        const closed = resolveBsplineSurfaceClosure(workingSurface, variableAxis, workingGeometry.options.modelPrecision).closed
        if (closed) {
            // When both seam representations are valid, choose the one closest to
            // the adjacent interior sample at each end of the completed walk.
            for (const [endpoint, neighbor] of [
                [0, 1],
                [isoSamples.length - 1, isoSamples.length - 2]
            ]) {
                const uv = isoSamples[endpoint].uv
                if (uv[variableAxis] !== variableDomain[0] && uv[variableAxis] !== variableDomain[1]) {
                    continue
                }
                const seed = isoSamples[neighbor].uv[variableAxis]
                uv[variableAxis] =
                    Math.abs(seed - variableDomain[0]) < Math.abs(seed - variableDomain[1]) ? variableDomain[0] : variableDomain[1]
            }
        }

        // A curve along a closed isoline can cross the seam between two stations.
        const walk = closed ? BsplinePcurveWalk.#continueAcrossSeams(workingGeometry, isoSamples) : isoSamples
        walk.debugProjectionCalls = projectedSamples.debugProjectionCalls
        if (typeof process !== 'undefined' && process?.env?.DEBUG_ISO_CURVE_ROOT === '1') {
            console.log('ISO_SAMPLES', JSON.stringify(walk.map((sample) => sample.uv)))
        }
        return walk
    }
}
