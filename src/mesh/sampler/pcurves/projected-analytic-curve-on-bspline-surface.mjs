import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { DegeneratePcurveSamples } from '../bspline/projected-pcurves/projected-degenerate-samples.mjs'
import { Hyperbola } from '../../../brep/surfaces/analytic/conics/hyperbola.mjs'
import { Parabola } from '../../../brep/surfaces/analytic/conics/parabola.mjs'
import { RetainedOwnerPcurve } from '../../../brep/pcurves/retained-owner-pcurve.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { EllipseSampleParameters } from '../sampling/ellipse-sample-parameters.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineSampleParameters } from '../bspline/sample-parameters.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'
import { CircularCurveParameters } from '../../../brep/curves/circular-point-parameter.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurface } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineSurfaceProjection } from '../../../brep/surfaces/bspline/projection/surface-projection.mjs'
import { PcurveInterpolation } from '../bspline/projected-pcurves/pcurve-interpolation.mjs'
import { BsplinePcurveWalk } from '../bspline/projected-pcurves/projection-walk.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { shouldRestartProjectedBsplineSurfaceWalkAtC0Knot } from '../bspline/projected-pcurves/continuation.mjs'
import { normalizeClosedProjectionWalk } from '../bspline/projected-pcurves/closed-projection-walk.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'
import { checkProjectedEndpointLineSamples } from '../bspline/projected-pcurves/endpoints/line-check.mjs'
import { SQUARED_LINEAR_COINCIDENCE_TOLERANCE, resolveBsplineSurfaceCornerProjection } from '../bspline/projected-pcurves/endpoints/corner-cache.mjs'
import { buildStoredPcurveEvaluation } from './stored/boundary.mjs'
import { buildRetainedPcurveEvaluation } from './retained-pcurve-evaluation.mjs'
import {
    resolveProjectedAnalyticBoundaryIsoEndpoints,
    resolveAnalyticBoundaryIsoSamples
} from '../sampling/projected-analytic-boundary-iso.mjs'
export { resolveProjectedAnalyticBoundaryIsoEndpoints } from '../sampling/projected-analytic-boundary-iso.mjs'

/** Projects analytic curves onto B-spline support and prepares their working pcurves. */
export class AnalyticPcurveProjection {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    static #PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT = 23
    static #PERIODIC_PARAMETER_COINCIDENCE_TOLERANCE = 1e-7
    static #UV_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Samples one retained analytic edge through the generated B-spline-surface pcurve.
     *
     * curve projection onto a surface first tests whether the projected curve can be represented
     * by the straight UV chord between its projected endpoints. When that test fails, it projects 23
     * uniformly spaced source-curve parameters and interpolates the resulting UV lattice into a cubic
     * pcurve. Meshing then evaluates the retained representation at the 3D edge parameters.
     *
     * @param {object} edge Analytic topological edge descriptor.
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number}} settings Meshing settings.
     * @param {number[][]} positions Retained 3D edge points in oriented edge order.
     * @param {{endpointProjectionSeeds?: (number[]|null)[], reverseProjectionWalk?: boolean, resolveProjection?: Function}} [options={}] Working-wire projection options.
     * @returns {{position: number[], uv: number[], parameter: number, pcurve: object}[]} Ordered edge samples, or an empty array.
     */
    static sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, positions, options = {}) {
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (
            surface?.type !== 'bspline_surface' ||
            !['line', 'circle', 'ellipse'].includes(curve?.type) ||
            !Array.isArray(positions) ||
            positions.length < 2
        ) {
            return []
        }

        const domain =
            curve.type === 'line'
                ? AnalyticPcurveProjection.resolveLineEdgeDomain(edge, curve, settings)
                : resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        if (!domain) {
            return []
        }

        const debugProjectedAnalyticEdge =
            typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_ANALYTIC_PCURVE_EDGE_ID === String(edge?.id ?? '')
        // A transferred and validated PCURVE remains authoritative for analytic edges too.
        // Regenerating it changes its same-range parameters and endpoint residuals.
        // Topology repair can translate a periodic seam's stored pcurve. Its retained
        // representation must also supply UV values after mesh resampling.
        const storedEvaluation = options.retainedPcurve
            ? buildRetainedPcurveEvaluation(options.retainedPcurve)
            : buildStoredPcurveEvaluation(edge, surface, settings)
        let pcurve =
            options.retainedPcurve ??
            storedEvaluation?.pcurve ??
            RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface)
        if (!pcurve) {
            const projection = options.resolveProjection?.() ?? options
            pcurve = AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, settings, {
                ...projection,
                endpointProjectionCache: projection.endpointProjectionCache ?? BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface),
                debugNewton: debugProjectedAnalyticEdge
            })
        }
        if (!pcurve) {
            return []
        }
        const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        const workingCurve = AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
        const samples = positions.map((position, index) => {
            const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
            const endpointParameter =
                retainedRange && (index === 0 || index === positions.length - 1)
                    ? curve.type === 'line'
                        ? domain[(index === 0) === (edge.curveMatchesEdgeOrientation !== false) ? 0 : 1]
                        : retainedRange[index === 0 ? 0 : 1]
                    : null
            const parameter =
                endpointParameter ??
                (curve.type === 'line' ? BsplineSampleParameters.getRetainedParameter(position, edge.curve) : null) ??
                (curve.type === 'line'
                    ? AnalyticPcurveProjection.#resolveRetainedLineParameter(curve, domain, position, settings)
                    : AnalyticPcurveProjection.#resolveRetainedPeriodicAnalyticParameter(edge, curve, domain, position, index, positions.length, settings))
            // Line parameters are measured along the normalized working-unit 3D line, while the
            // STEP descriptor can retain a non-unit direction. The caller's retained 3D positions are
            // therefore authoritative for line samples; periodic analytic curves can be reevaluated
            // directly from their angular parameters.
            const isTopologicalEndpoint = index === 0 || index === positions.length - 1
            // Edge discretization evaluates the transferred 3D curve, then substitutes the original
            // topological vertices at both ends. Scaling a document-unit conic evaluation
            // loses cancellation residues that remain observable near coordinate zero.
            const workingPoint =
                curve.type === 'line' || isTopologicalEndpoint ? null : WorkingPoint.read(position, scale) ?? AnalyticPcurveProjection.#evaluateProjectedAnalyticCurvePoint(workingCurve, parameter)
            const computedPosition = workingPoint
                ? WorkingPoint.retain(
                      workingPoint.map((value) => value / scale),
                      workingPoint,
                      scale
                  )
                : WorkingPoint.copy(position, position.slice())
            return {
                position: computedPosition,
                uv: storedEvaluation
                    ? storedEvaluation.evaluateUv(parameter)
                    : pcurve.type === 'line'
                      ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                      : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2),
                parameter,
                pcurve
            }
        })
        if (debugProjectedAnalyticEdge) {
            console.error(
                'DEBUG_PROJECTED_ANALYTIC_PCURVE',
                JSON.stringify({
                    edgeId: edge?.id ?? null,
                    curveMatchesEdgeOrientation: edge?.curveMatchesEdgeOrientation !== false,
                    domain,
                    pcurveControlPoints: pcurve.controlPoints,
                    pcurveKnotVector: pcurve.knotVector,
                    samples: samples.map((sample) => ({ parameter: sample.parameter, uv: sample.uv }))
                })
            )
        }
        return samples
    }

    /**
     * Builds the generated cubic pcurve for one analytic curve on a B-spline surface.
     *
     * @param {object} curve Transferred analytic curve descriptor.
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {number[]} domain Increasing parameter interval of the basis curve.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number}} settings Meshing settings.
     * @param {{endpointProjectionSeeds?: (number[]|null)[], reverseProjectionWalk?: boolean}} [options={}] Generated-pcurve wire-walk options.
     * @returns {object|null} Interpolated pcurve.
     * @internal
     */
    static buildCurvePcurve(curve, surface, domain, settings, options = {}) {
        const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        // Shape processing serializes tolerance3d through %g before edge repair rebuilds pcurves.
        // This path reads precision and units from settings; option copies of those
        // fields do not participate in its projector. Key only the inputs used by the projection.
        const workingPrecision = Math.max(Number(settings?.repairPrecision) || Number(settings?.modelPrecision) || 1e-7, 1e-12) * scale
        return PcurveCache.resolveBsplinePcurve(
            curve,
            surface,
            options,
            () => AnalyticPcurveProjection.#buildProjectedAnalyticCurvePcurveInScope(curve, surface, domain, options, scale, workingPrecision),
            ['analytic-on-bspline', domain, scale, workingPrecision],
            {
                reverseProjectionWalk: options?.reverseProjectionWalk,
                endpointProjectionSeeds: options?.endpointProjectionSeeds,
                endpointProjectionCache: options?.endpointProjectionCache
            }
        )
    }

    /**
     * Maps one projection-walk step to its source-parameter sample index.
     *
     * wire repair may request a missing pcurve in the reverse topological direction so the first
     * projected point is the endpoint already stored in its per-wire cache. The interpolated pcurve
     * remains parameterized in source-curve order; only the stateful projection walk is reversed.
     *
     * @param {number} walkIndex Zero-based stateful projection step.
     * @param {number} sampleCount Number of dense interpolation samples.
     * @param {boolean} reverseProjectionWalk Whether the solver traverses the curve backward.
     * @returns {number} Source-parameter sample index.
     */
    static resolveWalkSampleIndex(walkIndex, sampleCount, reverseProjectionWalk) {
        return reverseProjectionWalk ? sampleCount - walkIndex - 1 : walkIndex
    }

    /**
     * Computes the parameter of one projection sample in the original curve interval.
     *
     * The sampler computes the interval step once and then multiplies it by the integer point index.
     * Computing a normalized ratio first is algebraically equivalent but rounds differently across
     * a full periodic interval, which changes the interpolated pcurve by several ulps.
     *
     * @param {number[]} domain Increasing source-curve parameter domain.
     * @param {number} sampleIndex Zero-based source sample index.
     * @param {number} sampleCount Total number of source samples.
     * @param {number|null} [parameterStep=null] Precomputed interval step.
     * @returns {number} Source-curve sample parameter.
     */
    static resolveSampleParameter(domain, sampleIndex, sampleCount, parameterStep = null) {
        if (sampleIndex === 0) {
            return domain[0]
        }
        if (sampleIndex === sampleCount - 1) {
            return domain[1]
        }
        const step = parameterStep ?? (domain[1] - domain[0]) / (sampleCount - 1)
        return domain[0] + sampleIndex * step
    }

    /**
     * Builds the extrapolated seed passed to the next local surface projection.
     *
     * pcurve approximation keeps the raw projection from the previous UV result
     * for continuation. It does not apply periodic storage correction until the full projection walk
     * is complete. Preserving that distinction is observable when the first point is on a seam: the
     * second extrapolated seed can lie one full period outside the natural surface bounds.
     *
     * @param {number[]|null} previousUv Previous raw projected UV, or `null` for the first point.
     * @param {number[]} currentUv Current raw projected UV.
     * @returns {number[]} Seed for the next projection step.
     */
    static resolveContinuationSeed(previousUv, currentUv) {
        return Array.isArray(previousUv) ? [2 * currentUv[0] - previousUv[0], 2 * currentUv[1] - previousUv[1]] : currentUv.slice(0, 2)
    }

    /**
     * Applies periodic parameter wrapping with its cancellation-sensitive interval arithmetic.
     *
     * The projector reconstructs the period as `last - first` after centering the interval around the
     * previous coordinate. That reconstructed value can differ by an ulp from the nominal surface
     * period and is observable at the closing seam.
     *
     * @param {number} value Coordinate to adjust.
     * @param {number} first Inclusive period-window lower bound.
     * @param {number} last Inclusive period-window upper bound.
     * @returns {number} Coordinate adjusted into the period window.
     * @internal
     */
    static computedInPeriod(value, first, last) {
        const reconstructedPeriod = last - first
        if (
            !Number.isFinite(value) ||
            !Number.isFinite(first) ||
            !Number.isFinite(last) ||
            !(reconstructedPeriod > Number.EPSILON * Math.abs(last))
        ) {
            return value
        }
        return Math.max(first, value + reconstructedPeriod * Math.ceil((first - value) / reconstructedPeriod))
    }

    /**
     * Resolves the increasing parameter range of one transferred 3D line edge.
     *
     * STEP line descriptors keep a non-unit direction vector and use a normalized parameter range.
     * STEP transfer converts that representation to a 3D line, whose direction is normalized and whose
     * trimmed edge range is measured in the active working length unit.
     *
     * @param {object} edge Topological line edge.
     * @param {object} curve Line descriptor.
     * @param {{lengthUnitScale?: number}} settings Working-unit context.
     * @returns {number[]|null} Increasing working-unit line parameter range.
     * @internal
     */
    static resolveLineEdgeDomain(edge, curve, settings) {
        const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        const workingRange = TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, scale, 'curve')
        if (workingRange) {
            return workingRange
        }
        const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
        if (retainedRange) {
            return retainedRange.map((parameter) => parameter * scale)
        }
        const direction = resolveTransferredLineDirection(curve, scale)
        if (!Array.isArray(curve?.origin) || !direction) {
            return null
        }

        const workingOrigin = curve.origin.map((value) => value * scale)
        /**
         * Computes parameter for point for projected analytic curve on B-spline surface.
         * @param {number[]} point Point used for this evaluation or geometric test.
         * @returns {number} Value produced by the current operation.
         */
        const parameterForPoint = (point) =>
            point.reduce((sum, value, axis) => sum + (value * scale - workingOrigin[axis]) * direction[axis], 0)
        const first = parameterForPoint(edge?.start ?? [])
        const last = parameterForPoint(edge?.end ?? [])
        if (!Number.isFinite(first) || !Number.isFinite(last) || Math.abs(last - first) <= 1e-12) {
            return null
        }

        return first < last ? [first, last] : [last, first]
    }

    /**
     * Scales one analytic curve into the STEP transfer working unit.
     *
     * @param {object} curve Transferred analytic curve descriptor.
     * @param {number} scale Source-to-working length scale.
     * @returns {object} Working-unit analytic curve.
     * @internal
     */
    static buildWorkingAnalyticCurve(curve, scale) {
        const transferredLineDirection = curve.type === 'line' ? resolveTransferredLineDirection(curve, scale) : null
        return {
            ...curve,
            origin:
                curve.displacedLineTransfer?.scale === scale
                    ? curve.displacedLineTransfer.workingOrigin.slice()
                    : curve.origin.map((component) => component * scale),
            ...(transferredLineDirection
                ? {
                      direction: transferredLineDirection
                  }
                : {}),
            ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
            ...(curve.type === 'parabola' ? { focalLength: curve.focalLength * scale } : {}),
            ...(curve.type === 'ellipse' || curve.type === 'hyperbola'
                ? {
                      majorRadius: curve.majorRadius * scale,
                      minorRadius: curve.minorRadius * scale
                  }
                : {})
        }
    }

    /**
     * Builds an analytic pcurve on a cache miss with independent working adaptors.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @param {{ endpointProjectionSeeds?: (number[]|null)[], reverseProjectionWalk?: boolean }} options Optional overrides for this operation.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @param {number} workingPrecision Working precision used by the operation.
     * @returns {object|null} Retained pcurve or null if projection fails.
     */
    static #buildProjectedAnalyticCurvePcurveInScope(curve, surface, domain, options, scale, workingPrecision) {
        const workingCurve = AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
        const workingSurface = BsplinePcurveWalk.resolveScaledProjectionSurface(surface, scale, true)
        // Surface analysis retains surface distance search's grid for all projections
        // in this approximation, including the four preliminary line fitting probes.
        return withBsplineSurfaceEvaluationContext(workingSurface, () =>
            AnalyticPcurveProjection.#buildWorkingProjectedAnalyticCurvePcurve(workingCurve, workingSurface, domain, options, workingPrecision)
        )
    }

    /**
     * Generates an analytic pcurve within the converted surface's evaluator scope.
     * @param {object} workingCurve Analytic curve in working units.
     * @param {object} workingSurface B-spline support in working units.
     * @param {number[]} domain Curve parameter interval.
     * @param {object} options Projection-cache hints.
     * @param {number} workingPrecision Resolved repair precision in working units.
     * @returns {object|null} Retained pcurve.
     */
    static #buildWorkingProjectedAnalyticCurvePcurve(workingCurve, workingSurface, domain, options, workingPrecision) {
        const sampleParameterStep = (domain[1] - domain[0]) / (AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT - 1)
        const endpointLineState = AnalyticPcurveProjection.#resolveProjectedAnalyticEndpointLineState(
            workingCurve,
            workingSurface,
            domain,
            sampleParameterStep,
            workingPrecision,
            options
        )
        // Fit a line through the source samples before projecting the
        // interpolation walk. The chord check needs XYZ and parameters, not dense UVs.
        const sourceSamples = Array.from({ length: AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT }, (_, index) => {
            const parameter = AnalyticPcurveProjection.resolveSampleParameter(
                domain,
                index,
                AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT,
                sampleParameterStep
            )
            return { parameter, point: AnalyticPcurveProjection.#evaluateProjectedAnalyticCurvePoint(workingCurve, parameter) }
        })
        const endpointPcurve = AnalyticPcurveProjection.#buildProjectedAnalyticLinePcurve(
            workingSurface,
            sourceSamples,
            domain,
            workingPrecision,
            endpointLineState
        )
        if (endpointPcurve) {
            return endpointPcurve
        }
        // A successful chord fit bypasses the isoparametric test.
        // The latter projects the two physical endpoints once at linear tolerance.
        const boundaryIsoEndpoints = resolveProjectedAnalyticBoundaryIsoEndpoints(
            workingSurface,
            [sourceSamples[0].point, sourceSamples.at(-1).point],
            1e-7
        )
        const isoSamples = resolveAnalyticBoundaryIsoSamples(workingSurface, sourceSamples, boundaryIsoEndpoints)
        // For B-spline supports, use the accepted boundary parameters
        // directly. Continue from the previous UV only if the isoparametric test fails.
        const { rawProjectedSamples, firstSourceProjectionFromCache } = isoSamples
            ? { rawProjectedSamples: isoSamples, firstSourceProjectionFromCache: false }
            : AnalyticPcurveProjection.#projectNonIsoSamples(
                  workingCurve, workingSurface, domain, sourceSamples, endpointLineState, boundaryIsoEndpoints, options, workingPrecision
              )
        const projectedSamples = normalizeClosedProjectionWalk(workingSurface, rawProjectedSamples, {
            modelPrecision: workingPrecision,
            firstEndpointFromCache: firstSourceProjectionFromCache,
            cachedFirstUv: options.endpointProjectionSeeds?.[0],
            /**
             * Evaluates the analytic curve for the closed-surface seam check.
             * @param {number} parameter Parameter of the transferred curve.
             * @returns {number[]} XYZ position in working length units.
             */
            evaluatePoint: (parameter) => AnalyticPcurveProjection.#evaluateProjectedAnalyticCurvePoint(workingCurve, parameter),
            /**
             * Projects a point independently when the seam check needs a fresh UV.
             * @param {number[]} point Cartesian position in the working surface frame.
             * @returns {number[]} Projected U and V parameters on the support.
             */
            projectPoint: (point) => BsplineSurfaceProjection.projectPointToSurface(workingSurface, point, null, { precision: workingPrecision })
        })

        if (options?.debugNewton === true) {
            console.error(
                'DEBUG_PROJECTED_ANALYTIC_LATTICE',
                JSON.stringify({
                    workingCurve,
                    endpointLineState,
                    boundaryIsoEndpoints,
                    rawSamples: rawProjectedSamples.map((sample, index) => ({ parameter: sample.parameter, uv: sample.uv, point: sourceSamples[index].point })),
                    samples: projectedSamples.map((sample) => ({ parameter: sample.parameter, uv: sample.uv, point: sample.point }))
                })
            )
        }

        return PcurveInterpolation.buildInterpolatedFromSamples(
            {
                domain: domain.slice(),
                controlPoints: []
            },
            projectedSamples
        )
    }

    /**
     * Projects the non-isoparametric curve in the order chosen by pcurve construction's wire cache.
     * @param {object} workingCurve Analytic curve in working units.
     * @param {object} workingSurface B-spline support in the same units.
     * @param {number[]} domain Increasing range of the curve.
     * @param {{parameter: number, point: number[]}[]} sourceSamples Original ordered 3D curve samples.
     * @param {{recompute: boolean, probes: number[][], gap: number}} endpointLineState UV probes from line fitting.
     * @param {(number[]|null)[]} boundaryIsoEndpoints Optional fixed-boundary UV at each endpoint.
     * @param {object} options Wire traversal, endpoint seeds and diagnostic callbacks.
     * @param {number} workingPrecision topology repair projection precision in working units.
     * @returns {{rawProjectedSamples: {parameter: number, point: number[], uv: number[]}[], firstSourceProjectionFromCache: boolean}} Raw walk and first-endpoint cache provenance before seam adjustment.
     */
    static #projectNonIsoSamples(
        workingCurve, workingSurface, domain, sourceSamples, endpointLineState, boundaryIsoEndpoints, options, workingPrecision
    ) {
        const projectionCurve = {
            type: 'bspline_curve',
            degree: 1,
            controlPoints: [workingCurve.origin.slice(), workingCurve.origin.slice()],
            knotVector: [domain[0], domain[0], domain[1], domain[1]],
            weights: null,
            domain: domain.slice()
        }
        const rawProjectedSamples = Array(AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT)
        let previousAcceptedUv = null
        // Pcurve fitting starts with a default 2D point, then assigns a retained
        // line fitting endpoint to p2d before its early continue. The first interior
        // projection uses that endpoint without the later extrapolation step.
        let projectionSeedUv = [0, 0]
        let projectionGap = workingPrecision
        let firstSourceProjectionFromCache = false
        const debugNewton = options?.debugNewton === true
        for (let walkIndex = 0; walkIndex < AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT; walkIndex += 1) {
            const sampleIndex = AnalyticPcurveProjection.resolveWalkSampleIndex(
                walkIndex,
                AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT,
                options?.reverseProjectionWalk === true
            )
            const { parameter, point } = sourceSamples[sampleIndex]
            const boundaryIsoEndpoint =
                sampleIndex === 0
                    ? boundaryIsoEndpoints[0]
                    : sampleIndex === AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT - 1
                      ? boundaryIsoEndpoints[1]
                      : null
            const endpointSeed =
                sampleIndex === 0
                    ? options?.endpointProjectionSeeds?.[0]
                    : sampleIndex === AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT - 1
                      ? options?.endpointProjectionSeeds?.[1]
                      : null
            if (
                !boundaryIsoEndpoint &&
                !endpointLineState.recompute &&
                (sampleIndex === 0 || sampleIndex === AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT - 1)
            ) {
                const uv = endpointLineState.probes[sampleIndex === 0 ? 0 : 3].slice()
                rawProjectedSamples[sampleIndex] = { parameter, uv, point }
                projectionGap = endpointLineState.gap
                projectionSeedUv = uv.slice()
                previousAcceptedUv = uv
                if (sampleIndex === 0) {
                    firstSourceProjectionFromCache = Array.isArray(endpointSeed)
                }
                continue
            }
            const endpointProjectionOptions = {
                precision: workingPrecision,
                maxPrecision:
                    AnalyticPcurveProjection.#PERIODIC_PARAMETER_COINCIDENCE_TOLERANCE +
                    projectionGap * (sampleIndex === 0 || sampleIndex === AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT - 1 ? 1 : 1000),
                snapToBounds: false,
                ...(debugNewton
                    ? {
                          /**
                           * Computes on newton trace for projected analytic curve on B-spline surface.
                           * @param {unknown} trace Trace used by the operation.
                           * @returns {void} Updates the supplied trace.
                           */
                          onNewtonTrace: (trace) =>
                              console.error('DEBUG_PROJECTED_ANALYTIC_NEWTON', JSON.stringify({ sampleIndex, endpointSeed, trace }))
                      }
                    : {})
            }
            const cachedEndpointProjection =
                !boundaryIsoEndpoint && Array.isArray(endpointSeed)
                    ? shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(workingSurface, endpointSeed)
                        ? { uv: BsplineSurfaceProjection.projectPointToSurface(workingSurface, point, null, endpointProjectionOptions) }
                        : BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(
                              workingSurface,
                              point,
                              endpointSeed,
                              endpointProjectionOptions
                          )
                    : null
            const projectedUv =
                boundaryIsoEndpoint ??
                cachedEndpointProjection?.uv ??
                // Pcurve fitting recomputes either endpoint with point projection when no
                // cached endpoint survives line fitting. Only interior points use the
                // preceding extrapolated projection from the previous UV seed, including for conics.
                (sampleIndex === 0 || sampleIndex === AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT - 1
                    ? BsplineSurfaceProjection.projectPointToSurface(workingSurface, point, null, {
                          ...endpointProjectionOptions
                      })
                    : walkIndex === 0 || shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(workingSurface, projectionSeedUv)
                      ? BsplineSurfaceProjection.projectPointToSurface(
                            workingSurface,
                            point,
                            null,
                            workingCurve.type === 'line'
                                ? { precision: workingPrecision }
                                : {
                                      precision: workingPrecision,
                                      snapToBounds: false
                                  }
                        )
                      : BsplineSurfaceProjection.projectCurveParameterToSurface(workingSurface, projectionCurve, parameter, projectionSeedUv, {
                            continuationOnly: true,
                            allowOutOfBounds: true,
                            snapToBounds: false,
                            precision: workingPrecision,
                            maxPrecision: endpointProjectionOptions.maxPrecision,
                            curvePoint: point,
                            ...(debugNewton
                                ? {
                                      /**
                                       * Computes on newton trace for projected analytic curve on B-spline surface.
                                       * @param {unknown} trace Trace used by the operation.
                                       * @returns {void} Updates the supplied trace.
                                       */
                                      onNewtonTrace: (trace) =>
                                          console.error('DEBUG_PROJECTED_ANALYTIC_NEWTON', JSON.stringify({ sampleIndex, endpointSeed, trace }))
                                  }
                                : {})
                        }))
            const rawUv =
                // Use a retained endpoint from the isoparametric test directly.
                // Only an independent global projection canonicalizes
                // a periodic closing endpoint to the lower seam.
                walkIndex === 0 && !boundaryIsoEndpoint && !Array.isArray(endpointSeed)
                    ? AnalyticPcurveProjection.#canonicalizeProjectedAnalyticGlobalUv(workingSurface, projectedUv)
                    : projectedUv.slice(0, 2)
            rawProjectedSamples[sampleIndex] = { parameter, uv: rawUv, point }
            if (!boundaryIsoEndpoint) {
                projectionGap = Math.sqrt(
                    Vector3.squareDistance(point, BsplineSurface.evaluatePoint(workingSurface, rawUv, AnalyticPcurveProjection.#UNCLAMPED_SURFACE_VALUE))
                )
            }
            projectionSeedUv = AnalyticPcurveProjection.resolveContinuationSeed(previousAcceptedUv, rawUv)
            previousAcceptedUv = rawUv
            // Projection from the previous UV can fall back to point projection after Newton fails. The solver
            // still retains isFromCache and the original saved seam coordinate.
            if (sampleIndex === 0 && !boundaryIsoEndpoint && Array.isArray(endpointSeed)) {
                firstSourceProjectionFromCache = true
            }
        }

        DegeneratePcurveSamples.projectSamples(workingSurface, workingCurve, rawProjectedSamples, { modelPrecision: workingPrecision })
        return { rawProjectedSamples, firstSourceProjectionFromCache }
    }

    /**
     * Applies line fitting's endpoints, followed by interior probes only on periodic supports.
     *
     * These probes precede the dense approximation walk. In particular, the last endpoint is globally
     * projected unless it matches the preceding wire cache; it must not inherit the dense walk's
     * extrapolated continuation seed.
     *
     * @param {object} curve Analytic curve in working units.
     * @param {object} surface Hosting B-spline surface in working units.
     * @param {number[]} domain Increasing source-curve parameter range.
     * @param {number} parameterStep Uniform 23-point parameter step.
     * @param {number} precision Shape-fix projection precision in working units.
     * @param {{endpointProjectionSeeds?: (number[]|null)[]}} options Projection-cache options.
     * @returns {{probes: number[][], endpointProjectionSeeds: (number[]|null)[]}} Endpoint-line probe state.
     * @private
     */
    static #resolveProjectedAnalyticEndpointLineState(curve, surface, domain, parameterStep, precision, options) {
        const lastIndex = AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT - 1
        const sampleIndexes = [0, 1, lastIndex - 1, lastIndex]
        const endpointProjectionSeeds = (options?.endpointProjectionSeeds ?? [null, null]).slice()
        let cacheToleranceSquared = Math.max(precision * precision, SQUARED_LINEAR_COINCIDENCE_TOLERANCE)
        const probes = Array(4).fill(null)
        let savedProbeIndex = -1
        let savedUv = null
        const probeOrder = surface.uPeriodic === true || surface.vPeriodic === true ? [0, 3, 1, 2] : [0, 3]
        for (const probeIndex of probeOrder) {
            const sampleIndex = sampleIndexes[probeIndex]
            const parameter = AnalyticPcurveProjection.resolveSampleParameter(
                domain,
                sampleIndex,
                AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT,
                parameterStep
            )
            const point = AnalyticPcurveProjection.#evaluateProjectedAnalyticCurvePoint(curve, parameter)
            // line fitting's working tolerance grows after each probe. Its two interior
            // probes can therefore hit the preceding curve's endpoint cache too.
            const cached = options.endpointProjectionCache?.find(
                (entry) => Vector3.squareDistance(point, entry.point) < cacheToleranceSquared
            )
            const endpointSeed = cached?.uv ?? (probeIndex === 0 ? endpointProjectionSeeds[0] : probeIndex === 3 ? endpointProjectionSeeds[1] : null)
            if (cached && (probeIndex === 0 || probeIndex === 3)) {
                endpointProjectionSeeds[probeIndex === 0 ? 0 : 1] = cached.uv
            }
            if (Array.isArray(endpointSeed)) {
                savedProbeIndex = probeIndex;
                savedUv = endpointSeed
            }
            // Cached surface projector tries clamped support corners before either point projection or
            // the wire's endpoint hint. Analytic and B-spline curves share that projection cache.
            const seed =
                resolveBsplineSurfaceCornerProjection(surface, point, Math.sqrt(cacheToleranceSquared)) ??
                endpointSeed
            if (options.debugNewton) {
                console.error(
                    'DEBUG_PROJECTED_ANALYTIC_ENDPOINT_LINE',
                    JSON.stringify({
                        probeIndex,
                        point,
                        cacheToleranceSquared,
                        seed,
                        cache: options.endpointProjectionCache
                    })
                )
            }
            // Projection from the previous UV also applies its C0-knot restart to cached corners, including the
            // natural-domain endpoints. A local Newton solve can otherwise select another branch.
            if (Array.isArray(seed) && !shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(surface, seed)) {
                const cachedProjection = BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(surface, point, seed, {
                    precision,
                    maxPrecision: precision,
                    snapToBounds: false
                })
                if (cachedProjection?.uv) {
                    probes[probeIndex] = cachedProjection.uv.slice(0, 2)
                    cacheToleranceSquared = Math.max(
                        cacheToleranceSquared,
                        Vector3.squareDistance(
                            point,
                            BsplineSurface.evaluatePoint(surface, probes[probeIndex], AnalyticPcurveProjection.#UNCLAMPED_SURFACE_VALUE)
                        )
                    )
                    continue
                }
            }
            probes[probeIndex] = AnalyticPcurveProjection.#canonicalizeProjectedAnalyticGlobalUv(
                surface,
                BsplineSurfaceProjection.projectPointToSurface(surface, point, null, { precision })
            )
            cacheToleranceSquared = Math.max(
                cacheToleranceSquared,
                Vector3.squareDistance(point, BsplineSurface.evaluatePoint(surface, probes[probeIndex], AnalyticPcurveProjection.#UNCLAMPED_SURFACE_VALUE))
            )
        }

        const periodicDomains = [surface?.uPeriodic === true ? surface?.uDomain : null, surface?.vPeriodic === true ? surface?.vDomain : null]
        let recompute = false
        for (let axis = 0; axis < periodicDomains.length; axis += 1) {
            const period = Number(periodicDomains[axis]?.[1]) - Number(periodicDomains[axis]?.[0])
            if (Number.isFinite(period) && period > 0) {
                recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, axis, period, savedProbeIndex, savedUv?.[axis] ?? 0)
            }
        }

        // line fitting projects endpoints first and its two interior probes only for a
        // periodic support. Pcurve fitting retains the last projector gap on early continue.
        const gapIndex = periodicDomains.some(Boolean) ? 2 : 3
        const gapParameter = AnalyticPcurveProjection.resolveSampleParameter(
            domain,
            sampleIndexes[gapIndex],
            AnalyticPcurveProjection.#PROJECTED_ANALYTIC_CURVE_SAMPLE_COUNT,
            parameterStep
        )
        const gap = Math.sqrt(
            Vector3.squareDistance(
                AnalyticPcurveProjection.#evaluateProjectedAnalyticCurvePoint(curve, gapParameter),
                BsplineSurface.evaluatePoint(surface, probes[gapIndex], AnalyticPcurveProjection.#UNCLAMPED_SURFACE_VALUE)
            )
        )

        return {
            probes,
            recompute,
            gap,
            endpointProjectionSeeds: endpointProjectionSeeds.map((uv) => (Array.isArray(uv) ? uv.slice(0, 2) : null))
        }
    }

    /**
     * Canonicalizes a fresh global periodic projection onto the lower seam root.
     *
     * point-to-surface distance extrema reports coincident roots at a periodic B-spline seam on the lower parameter
     * boundary. The JS extrema replay can retain the numerically equivalent upper-bound root when its
     * reevaluated squared distance is a few ulps smaller. Generated pcurve continuation must start from
     * the raw lower root just as point-to-surface projection does.
     *
     * @param {object} surface Hosting B-spline surface descriptor.
     * @param {number[]} uv Fresh global projected UV.
     * @returns {number[]} Seam-canonical UV.
     * @private
     */
    static #canonicalizeProjectedAnalyticGlobalUv(surface, uv) {
        const canonicalUv = uv.slice(0, 2)
        for (let axis = 0; axis < 2; axis += 1) {
            const periodic = axis === 0 ? surface?.uPeriodic === true : surface?.vPeriodic === true
            const domain = axis === 0 ? surface?.uDomain : surface?.vDomain
            const lower = Number(domain?.[0])
            const upper = Number(domain?.[1])
            if (
                periodic &&
                Number.isFinite(lower) &&
                Number.isFinite(upper) &&
                Math.abs(canonicalUv[axis] - upper) <= AnalyticPcurveProjection.#UV_COINCIDENCE_TOLERANCE
            ) {
                canonicalUv[axis] = lower
            }
        }
        return canonicalUv
    }

    /**
     * Applies projected line construction for one projected analytic curve.
     *
     * On a C1 surface the solver evaluates every source point against the surface normal through the UV chord
     * at the corresponding curve parameter. A chord is retained when every tangential distance stays
     * within the STEP projection precision. The projector represents a chord whose UV length differs from the
     * curve-parameter span as a degree-one B-spline with the two projected endpoint poles.
     *
     * @param {object} surface Working-unit B-spline surface descriptor.
     * @param {{parameter: number, uv: number[], point: number[]}[]} projectedSamples Projected source lattice.
     * @param {number[]} domain Increasing source-curve parameter domain.
     * @param {number} precision Working-unit STEP projection precision.
     * @param {{probes?: number[][], endpointProjectionSeeds?: (number[]|null)[]}|null} [endpointLineState=null] Independent line fitting probes.
     * @returns {object|null} Ordered degree-one pcurve, or `null` when the chord test fails.
     * @private
     */
    static #buildProjectedAnalyticLinePcurve(surface, projectedSamples, domain, precision, endpointLineState = null) {
        if (projectedSamples.length < 2 || !(domain[1] - domain[0] > 1e-9)) {
            return null
        }

        const firstUv = endpointLineState?.probes?.[0] ?? projectedSamples[0].uv
        const lastUv = endpointLineState?.probes?.[3] ?? projectedSamples[projectedSamples.length - 1].uv
        if (!checkProjectedEndpointLineSamples(surface, firstUv, lastUv, projectedSamples, { modelPrecision: precision }).accepted) {
            return null
        }

        const pcurve = StraightPcurve.buildOrderedPcurve(firstUv, lastUv, domain[0], domain[1])
        if (Array.isArray(endpointLineState?.probes)) {
            Object.defineProperty(pcurve, 'endpointLineProjectionState', {
                configurable: true,
                value: endpointLineState
            })
        }
        return pcurve
    }

    /**
     * Resolves the 3D line parameter for one retained source-unit point.
     *
     * @param {object} curve Line descriptor.
     * @param {number[]} domain Increasing line domain.
     * @param {number[]} point Source-unit point on the line.
     * @param {{lengthUnitScale?: number}} settings Meshing settings.
     * @returns {number} Working-unit line parameter.
     * @private
     */
    static #resolveRetainedLineParameter(curve, domain, point, settings) {
        const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        const direction = resolveTransferredLineDirection(curve, scale)
        if (!Array.isArray(point) || !direction) {
            return domain[0]
        }

        const workingOrigin = curve.origin.map((value) => value * scale)
        const parameter = point.reduce((sum, value, axis) => sum + (value * scale - workingOrigin[axis]) * direction[axis], 0)
        return Math.max(domain[0], Math.min(domain[1], parameter))
    }

    /**
     * Resolves the basis-curve parameter attached to one retained oriented edge point.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} curve Transferred analytic curve descriptor.
     * @param {number[]} domain Increasing basis-curve domain.
     * @param {number[]} position Retained edge point.
     * @param {number} index Retained sample index.
     * @param {number} sampleCount Retained sample count.
     * @param {object} settings Meshing settings defining the working length unit.
     * @returns {number} Basis-curve parameter.
     * @private
     */
    static #resolveRetainedPeriodicAnalyticParameter(edge, curve, domain, position, index, sampleCount, settings) {
        const followsBasisCurve = edge?.curveMatchesEdgeOrientation !== false
        if (index === 0) {
            return followsBasisCurve ? domain[0] : domain[1]
        }
        if (index === sampleCount - 1) {
            return followsBasisCurve ? domain[1] : domain[0]
        }

        // Retained interior points already belong to the discretized basis-curve interval. Rounded
        // topological vertices can be off that curve; using them to rescale interior parameter ratios
        // changes the stored tessellation parameters. Only the first and last nodes use the edge range.
        // 2D edge tessellation evaluates its pcurve at curve tessellation's retained parameters.
        // Keep that parameter when the immutable sample still carries it; only untracked donor points
        // require projection back to the transferred analytic basis.
        const scale = Math.max(Number(settings?.lengthUnitScale) || 1, 1e-12)
        const parameter =
            curve.type === 'circle'
                ? (CircleSampleParameters.getRetainedParameter(position, curve) ??
                  CircularCurveParameters.projectPointParameter(
                      AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale),
                      position.map((component) => component * scale)
                  ))
                : (EllipseSampleParameters.getRetainedParameter(position, curve) ?? AnalyticGeometry.pointAngleOnEllipse(curve, position))
        const period = Math.PI * 2
        const shiftedParameter = parameter + Math.round(((domain[0] + domain[1]) * 0.5 - parameter) / period) * period
        return Math.max(domain[0], Math.min(domain[1], shiftedParameter))
    }

    /**
     * Evaluates one supported analytic curve.
     *
     * @param {object} curve Transferred analytic curve descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {number[]} 3D curve point.
     * @private
     */
    static #evaluateProjectedAnalyticCurvePoint(curve, parameter) {
        if (curve.type === 'line') {
            return curve.origin.map((value, axis) => value + curve.direction[axis] * parameter)
        }
        if (curve.type === 'parabola') {
            return Parabola.point(curve, parameter)
        }
        if (curve.type === 'hyperbola') {
            return Hyperbola.point(curve, parameter)
        }
        return curve.type === 'circle' ? AnalyticGeometry.evaluateCirclePoint(curve, parameter) : AnalyticGeometry.evaluateEllipsePoint(curve, parameter)
    }
}

export { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'
