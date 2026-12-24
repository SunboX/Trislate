import { StepMeshingScope, resolveTransferredLineDirection } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { DegeneratePcurveSamples } from './revolution-interpolation.mjs'
import { ConeEndpointPcurve, ConicalProjectionRecords } from '../../cone/wire-pcurves.mjs'
import {
    ProjectionCurveSamples,
    sampleAnalyticExtrusionProjectionWalk,
    adjustProjectedParameterByPeriod,
    unwrapProjectedPeriodicAnalyticPcurveUvs
} from './extrusion-projection.mjs'
import { WorkingExtrusionGeometry } from '../../extrusion/working-geometry.mjs'
import { StraightPcurve } from './straight-pcurve.mjs'
import { PcurveInterpolation } from './pcurve-interpolation.mjs'
import { SphericalProjectionContext } from '../../sphere/patches/boundaries/projection-context.mjs'
import { CylinderEndpointPcurve } from '../../cylinder/edge-pcurves.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingUv } from '../../geometry/working-point.mjs'
import { BsplineSurfaceExtrema } from '../../../../brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { BsplinePcurveWalk } from './projection-walk.mjs'
import { PcurveCache } from './cache/pcurve.mjs'
import { PcurveProjectionWalk } from './interpolation-band-matrix.mjs'
import { ProjectionGeometry } from './derivative-state.mjs'
import {
    projectToroidalEndpointProbes,
    resolveCylinderBoundaryIsoEndpointUvs,
    resolveToroidalBoundaryIsoEndpointUvs,
    resolveConeBoundaryIsoEndpointUvs
} from './endpoints/analytic-boundary-iso.mjs'
import { transferCurveGeometry } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { retainPcurveParameters } from '../../pcurves/shared-parameters.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { checkProjectedEndpointLineSamples } from './endpoints/line-check.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'

/**
 * Copies private pcurves from projected line construction and 2D B-spline interpolation.
 *
 * The interpolator allocates every pole, knot and domain array of its result as an ordinary array of numbers.
 * A retained fit can therefore be copied array by array. Curves from other producers may carry hidden provenance
 * on their poles and need the descriptor-preserving `PcurveCopyFactory`.
 */
export class InterpolatedPcurveCopy {
    /**
     * Retains a private line fitting or 2D B-spline interpolation result before any wire can edit its coefficients.
     * The producer owns every ordinary pole and knot. Its mutable line fitting probes are independent of the
     * frozen interpolation endpoints and must be copied for each curve on a surface.
     * @param {object} pcurve Fresh projected B-spline, line or fallback curve from PcurveApproximation.
     * @param {{bytes: number}} storage Scratch budget charged for the fit and its saved UV arrays.
     * @returns {(function(): object)|null} Independent fit factory, or null for a different producer.
     */
    static createProjectedSpline(pcurve, storage) {
        const state = pcurve.endpointLineProjectionState
        if (!state || !pcurve.projectionEndpointUvs || pcurve.workingUnitPcurve) {
            return null
        }
        // Projected line construction produces an unscaled line or degree-one
        // spline on a B-spline support. Only the interpolator publishes frozen, hidden probes.
        if (state.periodicityCorrected !== true && !InterpolatedPcurveCopy.#isFit(pcurve, 6)) {
            return null
        }
        const bytes = pcurve.type === 'line' ? 512 : InterpolatedPcurveCopy.measure(pcurve)
        storage.bytes += bytes + 1024 + state.endpointProjectionSeeds.length * 112
        const retained = InterpolatedPcurveCopy.#copyProjectedSpline(pcurve)
        return () => InterpolatedPcurveCopy.#copyProjectedSpline(retained)
    }

    /**
     * Copies the interpolator's numeric arrays and the line fitting continuation probes in their original order.
     * @param {object} pcurve Unmodified fit with hidden endpoint projection state.
     * @returns {object} Independent coefficients and mutable endpoint hints with the original property flags.
     */
    static #copyProjectedSpline(pcurve) {
        const copy = { ...pcurve, domain: pcurve.domain.slice() }
        if (pcurve.type === 'line') {
            copy.origin = pcurve.origin.slice()
            copy.direction = pcurve.direction.slice()
        } else {
            copy.controlPoints = pcurve.controlPoints.map((pole) => pole.slice())
            copy.knotVector = pcurve.knotVector.slice()
        }
        const state = pcurve.endpointLineProjectionState
        if (state.periodicityCorrected === true) {
            // StraightPcurve emits two writable endpoint UVs. The interpolator
            // keeps immutable probes on a hidden, non-configurable property.
            copy.projectionEndpointUvs = pcurve.projectionEndpointUvs.map((uv) => uv.slice())
        } else {
            Object.defineProperty(copy, 'projectionEndpointUvs', { value: pcurve.projectionEndpointUvs })
        }
        Object.defineProperty(copy, 'endpointLineProjectionState', {
            configurable: true,
            value: {
                ...state,
                probes: state.probes.map((uv) => uv?.slice() ?? null),
                endpointProjectionSeeds: state.endpointProjectionSeeds.map((uv) => uv?.slice() ?? null)
            }
        })
        return copy
    }

    /**
     * Snapshots a completed fit before its first reader can translate it.
     * @param {object} pcurve Fresh result of this import's interpolator, optionally with its working-unit twin.
     * @param {{bytes: number}} storage Scratch-budget accounting, increased by the retained numbers.
     * @returns {(function(): object)|null} Factory of independently mutable copies, or null for another representation.
     */
    static create(pcurve, storage) {
        const working = pcurve.workingUnitPcurve
        if (!InterpolatedPcurveCopy.#isFit(pcurve, working ? 8 : 6) || (working && !InterpolatedPcurveCopy.#isFit(working, 6))) {
            return null
        }
        storage.bytes += InterpolatedPcurveCopy.measure(pcurve)
        const retained = InterpolatedPcurveCopy.copy(pcurve)
        return () => InterpolatedPcurveCopy.copy(retained)
    }

    /**
     * Copies mutable coefficients and preserves immutable probes and the working curve's knot/domain aliases.
     * @param {object} pcurve Interpolated pcurve in the owning surface's UV coordinates, with `domain`, `controlPoints` and `knotVector`.
     * @returns {object} Independently mutable pcurve with the same numbers.
     */
    static copy(pcurve) {
        const copy = {
            ...pcurve,
            domain: pcurve.domain.slice(),
            controlPoints: pcurve.controlPoints.map((pole) => pole.slice()),
            knotVector: pcurve.knotVector.slice()
        }
        if (pcurve.projectionEndpointUvs) {
            Object.defineProperty(copy, 'projectionEndpointUvs', { value: pcurve.projectionEndpointUvs })
        }
        const working = pcurve.workingUnitPcurve
        if (working) {
            copy.workingUnitPcurve = InterpolatedPcurveCopy.copy(working)
            if (working.domain === pcurve.domain) {
                copy.workingUnitPcurve.domain = copy.domain
            }
            if (working.knotVector === pcurve.knotVector) {
                copy.workingUnitPcurve.knotVector = copy.knotVector
            }
            copy.parameterScaleFactor = pcurve.parameterScaleFactor.slice()
        }
        return copy
    }

    /**
     * Estimates one retained copy from its poles, flat knots and bounded adaptor, with the working-unit twin.
     * @param {object} pcurve Interpolated pcurve with `controlPoints` and `knotVector`.
     * @returns {number} Estimated bytes.
     */
    static measure(pcurve) {
        const own = 384 + pcurve.controlPoints.length * 112 + pcurve.knotVector.length * 8
        return pcurve.workingUnitPcurve ? own + InterpolatedPcurveCopy.measure(pcurve.workingUnitPcurve) : own
    }

    /**
     * Recognizes the interpolator's record: an unweighted cubic whose frozen endpoint probes are its only hidden field.
     * @param {object} pcurve Candidate fit.
     * @param {number} fields Number of enumerable fields of its representation.
     * @returns {boolean} Whether copying the numeric arrays computes the record.
     */
    static #isFit(pcurve, fields) {
        const probes = pcurve.projectionEndpointUvs
        return (
            pcurve.type === 'bspline_curve' &&
            pcurve.degree === 3 &&
            pcurve.weights === null &&
            Object.keys(pcurve).length === fields &&
            (probes === undefined ||
                (Object.isFrozen(probes) && !Object.prototype.propertyIsEnumerable.call(pcurve, 'projectionEndpointUvs')))
        )
    }
}

/** Interpolates pcurves on analytic support from projected samples. */
export class AnalyticPcurveInterpolation {
    /**
     * Builds one ordered interpolated stored pcurve for a toroidal owner.
     *
     * Pcurve construction first tests the repaired endpoint chord against the source curve's
     * distance to the surface normal. Only a rejected chord reaches cubic interpolation.
     *
     * @param {object} curve Analytic or B-spline edge curve descriptor with a retained domain.
     * @param {object} surface Hosting toroidal surface descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number}} [options={}] Projection units and precision.
     * @returns {object|null} Stored pcurve, or null when projection fails.
     */
    static buildInterpolatedToroidalPcurve(curve, surface, options = {}) {
        // STEP transfer scales poles before pcurve construction evaluates its projection lattice.
        // Projecting source-unit points and scaling afterward changes the retained cubic poles.
        const scale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
        const workingCurve =
            curve.type === 'line'
                ? {
                      ...transferCurveGeometry(curve, scale),
                      domain: options.workingParameterRange ?? curve.domain.map((value) => value * scale)
                  }
                : curve.type === 'bspline_curve'
                  ? { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
                  : { ...curve, origin: curve.origin.map((value) => value * scale), radius: curve.radius * scale }
        const workingSurface = {
            ...surface,
            origin: surface.origin.map((value) => value * scale),
            majorRadius: surface.majorRadius * scale,
            minorRadius: surface.minorRadius * scale
        }
        const workingOptions = {
            ...options,
            lengthUnitScale: 1,
            modelPrecision:
                Number(options.workingModelPrecision) || (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * scale
        }
        const [first, last] = workingCurve.domain
        const count = ProjectionCurveSamples.resolveOrderedSampleCount(workingCurve)
        const { probes } = AnalyticPcurveInterpolation.#resolveToroidalEndpointLineProbes(
            workingCurve,
            workingSurface,
            count,
            (last - first) / (count - 1),
            workingOptions
        )
        // The chord test uses every source sample in working units, independently of mesh deflection.
        const samples = Array.from({ length: count }, (unused, index) => {
            const parameter = index === count - 1 ? last : first + index * ((last - first) / (count - 1))
            return { parameter, point: ProjectionCurveSamples.evaluateParametricPosition(workingCurve, parameter) }
        })
        if (checkProjectedEndpointLineSamples(workingSurface, probes[0], probes[3], samples, workingOptions).accepted) {
            const pcurve = StraightPcurve.buildOrderedPcurve(probes[0], probes[3], first, last)
            return curve.type === 'line' ? retainPcurveParameters(pcurve, scale) : pcurve
        }
        const projectedSamples = AnalyticPcurveInterpolation.#sampleInterpolatedProjectedPeriodicAnalyticCurveOnSurfaceUvs(workingCurve, workingSurface, {
            ...options,
            lengthUnitScale: 1,
            modelPrecision: Number(options.modelPrecision) * scale
        })
        const pcurve = curve.type === 'line'
            ? PcurveInterpolation.buildInterpolatedPcurve(workingCurve, projectedSamples, { modelPrecision: workingOptions.modelPrecision })
            : PcurveInterpolation.buildInterpolatedFromSamples(workingCurve, projectedSamples)
        return curve.type === 'line' ? retainPcurveParameters(pcurve, scale) : pcurve
    }

    /**
     * Builds the straight or interpolated cubic pcurve for an analytic curve interval.
     *
     * Project 23 evenly spaced source parameters and unwrap the periodic coordinates in traversal
     * order before fitting a cubic with endpoint tangents. The explicit parameter interval lets
     * face repair split the fitted curve at seam intersections.
     *
     * @param {object} curve Analytic circle or ellipse descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} startParameter Source interval start.
     * @param {number} endParameter Source interval end.
     * @param {object} [settings={}] Projection precision and working units.
     * @returns {object|null} Stored line or B-spline pcurve, or null when unsupported.
     */
    static buildInterpolatedAnalyticPcurve(curve, surface, startParameter, endParameter, settings = {}) {
        const evaluatePoint = curve?.type === 'ellipse' ? AnalyticGeometry.evaluateEllipsePoint : curve?.type === 'circle' ? AnalyticGeometry.evaluateCirclePoint : null
        if (
            !evaluatePoint ||
            !Number.isFinite(startParameter) ||
            !Number.isFinite(endParameter) ||
            Math.abs(endParameter - startParameter) <= 1e-12
        ) {
            return null
        }
        if (surface?.type === 'linear_extrusion' && !settings.workingAnalyticExtrusion) {
            const { workingSurface, scale } = WorkingExtrusionGeometry.buildExtrusion(surface, [], settings)
            const workingCurve = {
                ...curve,
                origin: curve.origin.map((value) => value * scale),
                ...(curve.radius !== undefined ? { radius: curve.radius * scale } : {}),
                ...(curve.majorRadius !== undefined ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale } : {})
            }
            const workingPcurve = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(workingCurve, workingSurface, startParameter, endParameter, {
                ...settings,
                lengthUnitScale: 1,
                modelPrecision: (Number(settings.modelPrecision) || 1e-7) * scale,
                workingAnalyticExtrusion: true,
                endpointProjectionSeeds: settings.endpointProjectionSeeds?.map((uv) =>
                    uv ? (WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale]) : null
                )
            })
            return workingPcurve ? WorkingExtrusionGeometry.exposeExtrusionPcurve(workingPcurve, scale) : null
        }
        const sampleCount = 23
        const step = (endParameter - startParameter) / (sampleCount - 1)
        const samples = Array.from({ length: sampleCount }, (_, sampleIndex) => {
            const parameter = sampleIndex === sampleCount - 1 ? endParameter : startParameter + sampleIndex * step
            const point = evaluatePoint(curve, parameter)
            const seed =
                sampleIndex === 0
                    ? settings.endpointProjectionSeeds?.[0]
                    : sampleIndex === sampleCount - 1
                      ? settings.endpointProjectionSeeds?.[1]
                      : null
            const cachedUv =
                surface.type === 'linear_extrusion' && seed
                    ? BsplineSurfaceExtrema.refinePointToLinearExtrusionFromSeed(surface, point, seed, { precision: settings.modelPrecision })
                    : null
            const surfaceUv =
                surface.type === 'linear_extrusion'
                    ? (cachedUv ?? BsplineSurfaceExtrema.projectPointToLinearExtrusionExtrema(surface, point, { precision: settings.modelPrecision })?.uv)
                    : null
            return {
                parameter,
                point,
                uv: surfaceUv ?? AnalyticGeometry.projectToSurface(surface, point)
            }
        })
        if (samples.some((sample) => sample.uv.length < 2 || sample.uv.slice(0, 2).some((value) => !Number.isFinite(value)))) {
            return null
        }

        const periodicAxes = ProjectionGeometry.resolvePeriodicAxes(surface)
        const profilePeriod = surface.type === 'linear_extrusion' ? ProjectionGeometry.resolveProfilePeriod(surface.basisCurve) : null
        // Test the chord first. Shell assembly uses its normalized supporting line for intersections.
        const probes = [samples[0], samples[1], samples.at(-2), samples.at(-1)].map(({ uv }) => uv.slice())
        let recompute = false
        const savedIndex = settings.endpointProjectionSeeds?.[1] ? 3 : settings.endpointProjectionSeeds?.[0] ? 0 : -1
        const savedUv = savedIndex === 3 ? settings.endpointProjectionSeeds[1] : settings.endpointProjectionSeeds?.[0]
        for (let axis = 0; axis < periodicAxes.length; axis += 1) {
            if (periodicAxes[axis]) {
                recompute =
                    BsplinePcurveWalk.unwrapEndpointProbes(probes, axis, profilePeriod ?? Math.PI * 2, savedIndex, savedUv?.[axis] ?? 0) ||
                    recompute
            }
        }
        const endpointLine = checkProjectedEndpointLineSamples(surface, probes[0], probes[3], samples, settings)
        if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(settings?.debugEdgeId ?? '')) {
            console.error(
                'DEBUG_PROJECTED_ANALYTIC_ENDPOINT_LINE',
                JSON.stringify({
                    edgeId: settings.debugEdgeId,
                    domain: [startParameter, endParameter],
                    probes,
                    recompute,
                    seeds: settings.endpointProjectionSeeds,
                    accepted: endpointLine.accepted
                })
            )
        }
        if (endpointLine.accepted) {
            return StraightPcurve.buildOrderedPcurve(probes[0], probes[3], startParameter, endParameter, [
                1,
                LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
            ])
        }
        // The walk around a closed profile can insert samples beside its seam.
        let projectedSamples
        if (profilePeriod === null) {
            const unwrappedUvs = unwrapProjectedPeriodicAnalyticPcurveUvs(samples, periodicAxes)
            projectedSamples = samples.map((sample, sampleIndex) => ({ ...sample, uv: unwrappedUvs[sampleIndex] }))
        } else {
            projectedSamples = sampleAnalyticExtrusionProjectionWalk(curve, surface, samples, probes, recompute, settings)
        }
        const interpolated = PcurveInterpolation.buildInterpolatedFromSamples(
            { ...curve, domain: [startParameter, endParameter] },
            projectedSamples.map(({ parameter, uv }) => ({ parameter, uv }))
        )
        if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(settings?.debugEdgeId ?? '')) {
            console.error(
                'DEBUG_PROJECTED_ANALYTIC_INTERVAL_PCURVE',
                JSON.stringify({
                    edgeId: settings.debugEdgeId,
                    domain: [startParameter, endParameter],
                    samples: projectedSamples,
                    probes,
                    recompute,
                    pcurve: interpolated
                })
            )
        }
        return interpolated ? { ...interpolated, projectionEndpointUvs: [projectedSamples[0].uv, projectedSamples.at(-1).uv] } : null
    }

    /**
     * Builds the single interpolated cubic pcurve for an edge on a cylinder whose endpoint chord does not follow the curve.
     *
     * Project the same uniform lattice of `23 + 22n` source parameters used for spheres and tori.
     * Unwrap the angular coordinate before fitting a single cubic. A segmented fit can change
     * classification even when the 3D polygon is unchanged. A circle needs this fit as soon as its plane
     * is tilted against the cylinder axis by more than the transfer precision allows.
     *
     * @param {object} curve Line, circle or B-spline edge curve descriptor with its edge interval as domain.
     * @param {object} surface Hosting cylindrical surface descriptor.
     * @param {import('./cache/types.mjs').CylinderFitOptions} [options={}] Working units, repair tolerance and endpoint continuation.
     * @param {import('./cache/types.mjs').CylinderFitCapture|null} [capture=null] Receives the completed interpolated representation
     *     and its rejected chord after line fitting.
     * @returns {object|null} Interpolated or endpoint pcurve, or null when projection failed.
     */
    static buildInterpolatedCylindricalPcurve(curve, surface, options = {}, capture = null) {
        const retainedSamples = { capturesLattice: capture !== null }
        const endpointProjection = CylinderEndpointPcurve.preparePcurve(curve, surface, curve.domain, options, retainedSamples)
        if (endpointProjection?.pcurve) {
            return endpointProjection.pcurve
        }

        const workingUnitScale = Math.max(Math.abs(LengthUnitUtils.workingUnitScale(Number(options?.lengthUnitScale) || 1)), 1e-12)
        let alreadyTransferred = false
        const workingCurve = {
            ...curve,
            ...(curve.type === 'line'
                ? {
                      origin: curve.origin.map((value) => value * workingUnitScale),
                      direction: (alreadyTransferred = Boolean(options.workingCurveAlreadyTransferred))
                          ? curve.direction
                          : resolveTransferredLineDirection(curve, workingUnitScale),
                      domain: options.workingCurveDomain ?? curve.domain.map((value) => value * workingUnitScale)
                  }
                : curve.type === 'circle'
                  ? { origin: curve.origin.map((value) => value * workingUnitScale), radius: curve.radius * workingUnitScale }
                  : { controlPoints: curve.controlPoints.map((point) => point.map((component) => component * workingUnitScale)) })
        }
        const workingSurface = {
            ...surface,
            origin: surface.origin.map((component) => component * workingUnitScale),
            radius: surface.radius * workingUnitScale
        }
        const projectedSamples = AnalyticPcurveInterpolation.#sampleInterpolatedProjectedPeriodicAnalyticCurveOnSurfaceUvs(
            workingCurve,
            workingSurface,
            {
                ...options,
                endpointProjectionUvs: endpointProjection?.recompute
                    ? null
                    : endpointProjection?.endpoints.map(
                          (uv) => WorkingUv.read(uv, [1, workingUnitScale]) ?? [uv[0], uv[1] * workingUnitScale]
                      ),
                endpointProjectionSeeds: (endpointProjection?.endpointSeeds ?? options.endpointProjectionSeeds)?.map((uv) =>
                    uv ? (WorkingUv.read(uv, [1, workingUnitScale]) ?? [uv[0], uv[1] * workingUnitScale]) : null
                )
            },
            { retained: retainedSamples, sourceCurve: curve, scale: workingUnitScale, alreadyTransferred }
        )
        const interpolationWitness = { independent: false }
        const workingPcurve = PcurveInterpolation.buildInterpolatedPcurve(
            workingCurve,
            projectedSamples,
            { modelPrecision: (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * workingUnitScale },
            interpolationWitness
        )
        if (!workingPcurve) {
            return null
        }
        if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(options?.debugEdgeId ?? '')) {
            console.error(
                'DEBUG_PROJECTED_CYLINDER_PCURVE',
                JSON.stringify({ edgeId: options?.debugEdgeId ?? null, projectedSamples, workingPcurve })
            )
        }

        const pcurve = PcurveCache.markOwnedGeneratedCylinderPcurve({
            ...workingPcurve,
            controlPoints: workingPcurve.controlPoints.map((point) => [point[0], point[1] / workingUnitScale, point[2]]),
            workingUnitPcurve: workingPcurve,
            parameterScaleFactor: [1, workingUnitScale],
            projectionEndpointUvs: [projectedSamples[0].uv, projectedSamples.at(-1).uv].map((uv) =>
                WorkingUv.retain([uv[0], uv[1] / workingUnitScale], uv, [1, workingUnitScale])
            )
        }, interpolationWitness.independent ? endpointProjection?.normalLineCheck : null)
        if (capture) {
            capture.spline = pcurve
            capture.projection = endpointProjection
            capture.lattice = retainedSamples.lattice ?? null
            capture.readsPrecision = !interpolationWitness.independent
        }
        return pcurve
    }

    /**
     * Interpolates a single cubic pcurve for a B-spline trim on a cone.
     *
     * Conical owners use the same uniform `23 + 22n` projected parameter lattice as the other
     * periodic analytic surfaces. The pcurve is interpolated once across the trimmed edge interval;
     * using independent local fit segments moves seam intersections and therefore changes the healed
     * topology before meshing begins.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting conical surface descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number, workingCurveDomain?: number[],
     *     endpointProjectionSeeds?: (number[]|null)[], debugEdgeId?: number}} [options={}] Working units, chord tolerance,
     *     optional working trim interval, and the two preceding endpoint UV hints in traversal order.
     * @returns {object|null} Independently owned chord or interpolated spline in document UV, or null if projection fails.
     */
    static buildInterpolatedConicalPcurve(curve, surface, options = {}) {
        // Projection onto a cone uses the trim, working precision and two cached endpoint
        // hints. Each hint selects a period for the chord test and slant-coordinate walk.
        // The cache key therefore needs only the resolved hints and the other inputs.
        const precision = options.repairPrecision ?? options.modelPrecision
        const scale = options.lengthUnitScale
        // UV bounds may require the same chord at document precision after face repair
        // used its own tolerance. Compare the unrounded working distance with the chord
        // tolerance, including the guard for values above one. Singular and interpolated
        // curves still require an exact match on the input precision.
        const share =
            StepMeshingScope.hasUnobservedMeshingInput() && Number.isFinite(precision) && precision > 0 && Number.isFinite(scale) && scale > 0
        const working = share ? precision * LengthUnitUtils.workingUnitScale(scale) : 0
        const tolerance = share ? (working * working > 1 ? 1e-7 : working || 1e-7) : null
        const projections = PcurveCache.resolvePcurve(
            curve,
            surface,
            options,
            () => new ConicalProjectionRecords(),
            ['conical-interpolation', options.workingCurveDomain, share],
            { lengthUnitScale: scale, repairPrecision: share ? undefined : precision },
            false,
            ConicalProjectionRecords.share
        )
        return projections.resolve(
            options.endpointProjectionSeeds,
            (capture) => AnalyticPcurveInterpolation.#buildConicalPcurve(curve, surface, options, capture),
            share ? precision : null,
            tolerance
        )
    }

    /**
     * Builds the cubic stored pcurve for a B-spline trim on a sphere.
     *
     * Project the same uniform lattice of `23 + 22n` parameters used for tori. Unwrap the
     * longitude before fitting a single cubic so that the Delaunay boundary stays intact.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting spherical surface descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number,
     *     endpointProjectionSeeds?: (number[]|null)[], debugEdgeId?: number}} [options={}] Working units, chord tolerance
     *     and the two preceding endpoint UV hints in traversal order.
     * @returns {object|null} Independently owned chord or interpolated spline in document UV, or null if projection fails.
     */
    static buildInterpolatedSphericalPcurve(curve, surface, options = {}) {
        // Analytic surface evaluation inverts each point of the lattice directly. Only the working units, the chord tolerance and
        // the two resolved endpoint hints enter line fitting, the singular endpoint repair and the period walk.
        const projectionInputs = surface?.type === 'sphere'
            ? {
                  lengthUnitScale: options.lengthUnitScale,
                  repairPrecision: options.repairPrecision ?? options.modelPrecision,
                  endpointProjectionSeeds: options.endpointProjectionSeeds
              }
            : options
        return PcurveCache.resolvePcurve(
            curve, surface, options,
            () => AnalyticPcurveInterpolation.#buildSphericalPcurve(curve, surface, options),
            ['spherical-interpolation'], projectionInputs, false, InterpolatedPcurveCopy.create
        )
    }

    /**
     * Builds a missing spherical pcurve by testing the endpoint chord before fitting a cubic.
     * @param {object} curve B-spline trim with `controlPoints` and `domain` in document units.
     * @param {object} surface Spherical support with `origin` and `radius` in document units.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number,
     *     endpointProjectionSeeds?: (number[]|null)[], debugEdgeId?: number}} options Projection options of this visit.
     * @returns {object|null} Fresh chord or interpolated spline, or null if projection fails.
     */
    static #buildSphericalPcurve(curve, surface, options) {
        const line = AnalyticPcurveInterpolation.#buildSphericalEndpointPcurve(curve, surface, options)
        if (line) {
            return line
        }
        // STEP geometry conversion transfers poles before pcurve construction evaluates its projection lattice.
        const scale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
        const workingCurve = { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const projectedSamples = AnalyticPcurveInterpolation.#sampleInterpolatedProjectedPeriodicAnalyticCurveOnSurfaceUvs(workingCurve, workingSurface, {
            ...options,
            lengthUnitScale: 1,
            modelPrecision: Number(options.modelPrecision) * scale,
            repairPrecision: Number(options.repairPrecision ?? options.modelPrecision) * scale
        })
        const pcurve = PcurveInterpolation.buildInterpolatedFromSamples(curve, projectedSamples)
        if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(options?.debugEdgeId ?? '')) {
            console.error(
                'DEBUG_PROJECTED_SPHERE_PCURVE',
                JSON.stringify({
                    edgeId: options?.debugEdgeId ?? null,
                    surface,
                    projectedSamples,
                    pcurve
                })
            )
        }
        return pcurve
    }

    /**
     * Builds a missing conical pcurve by testing the endpoint chord before fitting a cubic.
     * @param {object} curve B-spline trim with its parameter interval in `domain`.
     * @param {object} surface Cone with an origin, reference radius and semi-angle.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, repairPrecision?: number, workingCurveDomain?: number[],
     *     endpointProjectionSeeds?: (number[]|null)[], debugEdgeId?: number}} options Working units, precision, trim and ordered endpoint hints.
     * @param {import('../../cone/types.mjs').ConicalProjectionCapture} capture Receives the probes and regular chord measurement.
     * @returns {object|null} Fresh chord or interpolated spline, or null if projection fails.
     */
    static #buildConicalPcurve(curve, surface, options, capture) {
        const endpointProjection = ConeEndpointPcurve.preparePcurve(curve, surface, options, curve?.domain, capture)
        if (endpointProjection?.pcurve) {
            return endpointProjection.pcurve
        }
        const scale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
        const workingCurve = {
            ...ConeEndpointPcurve.scaleConeSourceCurve(curve, scale),
            ...(['line', 'parabola'].includes(curve.type)
                ? { domain: options.workingCurveDomain ?? curve.domain.map((value) => value * scale) }
                : {})
        }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const projectedSamples = AnalyticPcurveInterpolation.#sampleInterpolatedProjectedPeriodicAnalyticCurveOnSurfaceUvs(workingCurve, workingSurface, {
            ...options,
            coneSlantV: true,
            endpointProjectionUvs: endpointProjection?.recompute ? null : endpointProjection?.endpoints
        })
        const workingPcurve = PcurveInterpolation.buildInterpolatedFromSamples(workingCurve, projectedSamples)
        const uvScale = scale / Trigonometry.cos(surface.semiAngle)
        const pcurve = workingPcurve
            ? {
                  ...workingPcurve,
                  controlPoints: workingPcurve.controlPoints.map(([u, v]) => [u, v / uvScale, 0]),
                  workingUnitPcurve: workingPcurve,
                  parameterScaleFactor: [1, uvScale]
              }
            : null
        if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(options?.debugEdgeId ?? '')) {
            console.error(
                'DEBUG_PROJECTED_CONE_PCURVE',
                JSON.stringify({
                    edgeId: options?.debugEdgeId ?? null,
                    projectedSamples,
                    pcurve
                })
            )
        }
        return pcurve
    }

    /**
     * Applies line fitting before a spherical B-spline trim reaches the cubic approximation path.
     * @param {object} curve B-spline trim with control points and a parameter domain.
     * @param {object} surface Sphere with its center and radius in document units.
     * @param {object} options Unit scale, model and repair tolerances, and optional endpoint projection seeds.
     * @returns {object|null} Straight pcurve, or null if periodic repair or a failed chord test requires interpolation.
     */
    static #buildSphericalEndpointPcurve(curve, surface, options) {
        const scale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
        const workingCurve = { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
        const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
        const [first, last] = curve.domain
        const count = ProjectionCurveSamples.resolveOrderedSampleCount(curve)
        const step = (last - first) / (count - 1)
        const samples = Array.from({ length: count }, (unused, index) => {
            const parameter = index === count - 1 ? last : first + index * step
            return { parameter, point: BsplineCurve.evaluateParametricPosition(workingCurve, parameter) }
        })
        const projected = [0, 1, count - 2, count - 1].map((index) => AnalyticGeometry.projectToSurface(workingSurface, samples[index].point))
        const savedIndex = options.endpointProjectionSeeds?.[1] ? 3 : options.endpointProjectionSeeds?.[0] ? 0 : -1
        const recompute = BsplinePcurveWalk.unwrapEndpointProbes(
            projected,
            0,
            Math.PI * 2,
            savedIndex,
            savedIndex < 0 ? 0 : options.endpointProjectionSeeds[savedIndex === 0 ? 0 : 1][0]
        )
        // A request to reproject the endpoints invalidates the chord even if its
        // distances to the surface normals would pass the geometric test.
        if (recompute) {
            return null
        }
        const check = checkProjectedEndpointLineSamples(workingSurface, projected[0], projected[3], samples, {
            modelPrecision: (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * scale,
            lengthUnitScale: 1
        })
        return check.accepted ? StraightPcurve.buildOrderedPcurve(projected[0], projected[3], first, last) : null
    }

    /**
     * Samples the uniform stored-pcurve projection walk shared by periodic analytic surfaces.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting periodic analytic surface descriptor.
     * @param {object} [options={}] Projection settings and endpoint seeds.
     * @param {?object} [prepared=null] Private cylindrical line-check sample state.
     * @returns {{parameter: number, uv: number[]}[]} Exact projected UV samples.
     * @private
     */
    static #sampleInterpolatedProjectedPeriodicAnalyticCurveOnSurfaceUvs(curve, surface, options = {}, prepared = null) {
        const [domainStart, domainEnd] = curve.domain?.slice?.() ?? [0, 0]
        const domainLength = domainEnd - domainStart
        if (!Number.isFinite(domainLength) || Math.abs(domainLength) < 1e-9) {
            return []
        }

        const sampleCount = ProjectionCurveSamples.resolveOrderedSampleCount(curve)
        const periodicAxes = ProjectionGeometry.resolvePeriodicAxes(surface)
        const samples = []
        // Curve point sampling divides the domain once.
        // Multiplying a pre-divided sample ratio changes interpolation knots by several ULPs.
        const parameterStep = domainLength / (sampleCount - 1)
        const preparedSamples = prepared
            ? CylinderEndpointPcurve.readPreparedCylinderSamples(
                  prepared.retained,
                  prepared.sourceCurve,
                  prepared.scale,
                  sampleCount,
                  domainStart,
                  domainEnd,
                  prepared.alreadyTransferred
              )
            : null
        const resolveBoundaryIso =
            surface.type === 'torus'
                ? resolveToroidalBoundaryIsoEndpointUvs
                : surface.type === 'cone'
                  ? resolveConeBoundaryIsoEndpointUvs
                  : resolveCylinderBoundaryIsoEndpointUvs
        const endpoints3d = preparedSamples
            ? [preparedSamples[0].point, preparedSamples.at(-1).point]
            : [ProjectionCurveSamples.evaluateParametricPosition(curve, domainStart), ProjectionCurveSamples.evaluateParametricPosition(curve, domainEnd)]
        const endpointIsoUvs =
            surface.type === 'sphere'
                ? SphericalProjectionContext.resolveProjectionIsoEndpointUvs(surface, endpoints3d, Number(options.lengthUnitScale) || 1)
                : resolveBoundaryIso(surface, endpoints3d)
        const torusProbes =
            surface.type === 'torus'
                ? AnalyticPcurveInterpolation.#resolveToroidalApproximationEndpointProbes(curve, surface, sampleCount, parameterStep, options)
                : null
        // Boundary isolines bypass the endpoint cache. Center the unwrapped samples
        // before interpolation even if the chord test found a cached first endpoint.
        const isFromCache = Boolean(options.endpointProjectionSeeds?.[0]) && !endpointIsoUvs[0]
        let seedUv = options.endpointProjectionSeeds?.[0] ?? null
        let previousAcceptedUv = null

        for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
            const parameter =
                sampleIndex === 0 ? domainStart : sampleIndex === sampleCount - 1 ? domainEnd : domainStart + sampleIndex * parameterStep
            const point = preparedSamples?.[sampleIndex].point ?? ProjectionCurveSamples.evaluateParametricPosition(curve, parameter)
            const endpointIsoUv = sampleIndex === 0 ? endpointIsoUvs[0] : sampleIndex === sampleCount - 1 ? endpointIsoUvs[1] : null
            if (sampleIndex === sampleCount - 1 && options.endpointProjectionSeeds?.[1]) {
                seedUv = options.endpointProjectionSeeds[1]
            }
            seedUv =
                endpointIsoUv ??
                (surface.type === 'cylinder'
                    ? CylinderEndpointPcurve.projectCylinderParameters(surface, point)
                    : surface.type === 'cone'
                      ? ConeEndpointPcurve.projectConeParameters(surface, point).map((value, axis) =>
                            axis === 1 && !options.coneSlantV ? value * Trigonometry.cos(surface.semiAngle) : value
                        )
                      : PcurveProjectionWalk.resolveWalkUv(surface, curve, parameter, point, seedUv, options))
            if (['cone', 'cylinder'].includes(surface.type) && !endpointIsoUv && options.endpointProjectionUvs) {
                // Keep the repaired probes after rejecting the chord. Reprojecting them
                // would discard the period chosen by the chord test.
                if (sampleIndex === 0) {
                    seedUv = options.endpointProjectionUvs[0].slice()
                } else if (sampleIndex === sampleCount - 1) {
                    seedUv = options.endpointProjectionUvs[1].slice()
                }
            }
            if (surface.type === 'torus') {
                // Boundary isoline hits take precedence over cached or repaired probes,
                // even when the rest of the curve leaves the isoline.
                if (endpointIsoUv) {
                    seedUv = endpointIsoUv.slice()
                } else if (torusProbes && sampleIndex === 0) {
                    seedUv = torusProbes[0].slice()
                } else if (torusProbes && sampleIndex === sampleCount - 1) {
                    seedUv = torusProbes[3].slice()
                } else {
                    // Project new points into the canonical period. The endpoint probes above
                    // already carry their repaired periodic coordinates.
                    seedUv = seedUv.map((value) => value + adjustProjectedParameterByPeriod(value, Math.PI, Math.PI * 2))
                    if (sampleIndex === 0 && options.endpointProjectionSeeds?.[0]) {
                        seedUv = seedUv.map((value, axis) => {
                            const saved = options.endpointProjectionSeeds[0][axis]
                            let minimum = 0
                            let maximum = Math.PI * 2
                            while (minimum > saved) {
                                minimum -= Math.PI * 2
                                maximum -= Math.PI * 2
                            }
                            while (maximum < saved) {
                                minimum += Math.PI * 2
                                maximum += Math.PI * 2
                            }
                            return value + adjustProjectedParameterByPeriod(value, (minimum + maximum) / 2, Math.PI * 2)
                        })
                    }
                }
            }
            samples.push({
                parameter,
                uv: seedUv
            })
            const nextSeedUv = PcurveProjectionWalk.projectContinuationUv(previousAcceptedUv, seedUv)
            previousAcceptedUv = seedUv
            seedUv = nextSeedUv
        }

        if ((surface.type === 'cone' && options.coneSlantV) || surface.type === 'sphere') {
            // Repair the free coordinate at singular endpoints before unwrapping
            // periodic coordinates and interpolating the 2D B-spline.
            DegeneratePcurveSamples.projectSamples(surface, curve, samples, {
                modelPrecision: (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * (options.lengthUnitScale ?? 1)
            })
        }
        if (surface.type === 'sphere') {
            // Boundary isolines bypass the endpoint cache. Repair both spherical periods
            // before angular unwrapping so that a positive V angle cannot shift every
            // sample by a full turn.
            SphericalProjectionContext.normalizeProjectionWalk(samples, isFromCache ? options.endpointProjectionSeeds[0] : null)
            return samples
        }
        // First canonicalize the uncached starting point, then unwrap the samples
        // and center the full UV extent. Perform these translations before fitting,
        // including on cylinders closed in U. Shifting the fitted poles instead
        // changes rounding in the band solve and the later shell intersection.
        const canonicalizePeriodicWalk = ['torus', 'cone', 'cylinder'].includes(surface.type) && !isFromCache
        if (canonicalizePeriodicWalk) {
            for (let axis = 0; axis < periodicAxes.length; axis += 1) {
                if (!periodicAxes[axis]) {
                    continue
                }
                while (samples[0].uv[axis] < 0) {
                    samples[0].uv[axis] += Math.PI * 2
                }
                while (samples[0].uv[axis] > Math.PI * 2) {
                    samples[0].uv[axis] -= Math.PI * 2
                }
            }
        }
        if (isFromCache && ['cylinder', 'cone'].includes(surface.type)) {
            // Place the first coordinate in the period containing the saved projection
            // before unwrapping. Keeping only the final equivalent angle changes rounding.
            for (let axis = 0; axis < periodicAxes.length; axis += 1) {
                if (!periodicAxes[axis]) {
                    continue
                }
                const saved = options.endpointProjectionSeeds[0][axis]
                const period = Math.PI * 2
                let minimum = 0,
                    maximum = period
                while (minimum > saved) {
                    minimum -= period
                    maximum -= period
                }
                while (maximum < saved) {
                    minimum += period
                    maximum += period
                }
                const value = samples[0].uv[axis]
                const difference = value - 0.5 * (minimum + maximum)
                if (Math.abs(difference) > period * 0.5) {
                    samples[0].uv[axis] += (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
                }
            }
        }
        const unwrappedUvs = unwrapProjectedPeriodicAnalyticPcurveUvs(samples, periodicAxes)
        if (canonicalizePeriodicWalk) {
            for (let axis = 0; axis < periodicAxes.length; axis += 1) {
                if (!periodicAxes[axis]) {
                    continue
                }
                const values = unwrappedUvs.map((uv) => uv[axis])
                const midpoint = 0.5 * (LongLists.minimum(values) + LongLists.maximum(values))
                const shift = midpoint > Math.PI * 2 ? -Math.PI * 2 : midpoint < 0 ? Math.PI * 2 : 0
                if (shift) {
                    for (const uv of unwrappedUvs) {
                        uv[axis] += shift
                    }
                }
            }
        }

        return samples.map((sample, sampleIndex) => ({
            parameter: sample.parameter,
            uv: unwrappedUvs[sampleIndex]
        }))
    }

    /**
     * Keeps repaired chord probes unless the final periodic axis requests new projections.
     * The V decision overwrites the U decision when both axes are periodic.
     * @param {object} curve Source B-spline in increasing parameter order.
     * @param {object} surface Toroidal support.
     * @param {number} sampleCount Uniform projection lattice size.
     * @param {number} parameterStep Lattice step.
     * @param {object} options Previous curve's endpoint cache.
     * @returns {number[][]|null} Four repaired probes, or null when endpoints are recomputed.
     */
    static #resolveToroidalApproximationEndpointProbes(curve, surface, sampleCount, parameterStep, options) {
        const { probes, recompute } = AnalyticPcurveInterpolation.#resolveToroidalEndpointLineProbes(curve, surface, sampleCount, parameterStep, options)
        return recompute ? null : probes
    }

    /**
     * Projects and repairs the four toroidal probes before testing the endpoint chord.
     * @param {object} curve B-spline edge with its trimmed parameter domain.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {number} sampleCount Sample count used by the operation.
     * @param {number} parameterStep Parameter STEP used by the operation.
     * @param {{ lengthUnitScale: number, modelPrecision: number, repairPrecision?: number }} options Optional overrides for this operation.
     * @returns {{ probes: number[][], recompute: boolean }} Toroidal endpoint line probes.
     */
    static #resolveToroidalEndpointLineProbes(curve, surface, sampleCount, parameterStep, options) {
        const [first, last] = curve.domain
        const parameters = [first, first + parameterStep, first + (sampleCount - 2) * parameterStep, last]
        const { probes, savedIndex, savedUv: saved } = projectToroidalEndpointProbes(curve, surface, parameters, options)
        let recompute = false
        for (let axis = 0; axis < 2; axis += 1) {
            recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, axis, Math.PI * 2, savedIndex, saved?.[axis] ?? 0)
        }
        return { probes, recompute }
    }
}
