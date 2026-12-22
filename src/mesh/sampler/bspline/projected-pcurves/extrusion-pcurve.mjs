import { ExtrusionIsoProjection } from '../../../../brep/surfaces/analytic/adaptors/analytic-extrusion-isos.mjs'
import { ProjectionCurveSamples } from './projection-curve-samples.mjs'
import { WorkingExtrusionGeometry } from '../../extrusion/working-geometry.mjs'
import { StraightPcurve } from './straight-pcurve.mjs'
import { WorkingTangentialCurve } from '../rails/working-tangential-curve-evaluation.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import { BsplinePcurveWalk } from './projection-walk.mjs'
import { PcurveInterpolation } from './pcurve-interpolation.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { PcurveProjectionWalk } from './interpolation-band-matrix.mjs'
import { ProjectionGeometry } from './derivative-state.mjs'
import { projectPointOnAnalyticExtrusion } from '../../../../brep/surfaces/analytic/adaptors/analytic-extrusion-point-projection.mjs'
import { evaluateBsplineExtrusionAdaptorPoint } from '../../../../brep/surfaces/bspline/adaptors/extrusion-adaptor.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { checkProjectedEndpointLine } from './endpoints/line-check.mjs'
import { normalizeClosedProjectionWalk } from './closed-projection-walk.mjs'
import { unwrapProjectedPeriodicAnalyticPcurveUvs } from './periodic-projection-uvs.mjs'

/**
 * Builds the single interpolated cubic pcurve for a curve on a linear extrusion.
 *
 * Project a uniform lattice of `23 + 22n` source parameters, then interpolate
 * a cubic B-spline in UV space. Even a straight 3D line can project away from
 * its endpoint chord on a curved support. On a closed extrusion profile, use
 * the projected traversal direction to choose the first seam branch and preserve
 * the orientation of full turns.
 *
 * @param {object} curve B-spline rail or transferred line with its edge parameter range.
 * @param {object} surface Hosting linear-extrusion surface descriptor.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options={}] Projection options.
 * @returns {object|null} Interpolated pcurve analogue.
 */
export function buildInterpolatedProjectedLinearExtrusionCurveOnSurface(curve, surface, options = {}) {
    // Project both endpoints independently before starting the continuation walk.
    // The geometric chord check can retain a degree-one pcurve even when the source edge and
    // extrusion basis have different parameterization and a small normal separation.
    const [firstParameter, lastParameter] = curve.domain ?? [0, 0]
    const firstUv = PcurveProjectionWalk.resolveWalkUv(
        surface,
        curve,
        firstParameter,
        ProjectionCurveSamples.evaluateParametricPosition(curve, firstParameter),
        options.endpointProjectionSeeds?.[0] ?? null,
        options
    )
    const lastUv = PcurveProjectionWalk.resolveWalkUv(
        surface,
        curve,
        lastParameter,
        ProjectionCurveSamples.evaluateParametricPosition(curve, lastParameter),
        options.endpointProjectionSeeds?.[1] ?? null,
        options
    )
    const endpointState = adjustProjectedExtrusionPeriodicEndpoints(curve, surface, firstUv, lastUv, options)
    if (checkProjectedEndpointLine(curve, surface, firstUv, lastUv, firstParameter, lastParameter, options).accepted) {
        return StraightPcurve.buildOrderedPcurve(firstUv, lastUv, firstParameter, lastParameter, [
            1,
            LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
        ])
    }

    const projectedSamples = sampleInterpolatedProjectedLinearExtrusionCurveOnSurfaceUvs(
        curve,
        surface,
        options,
        [firstUv, lastUv],
        endpointState
    )
    const scale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
    // 2D B-spline interpolation solves the transferred pcurve coordinates. Solving source V
    // and multiplying its poles afterward changes both the poles and cached point evaluation residuals.
    const workingSamples = projectedSamples.map((sample) => ({
        ...sample,
        uv: WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale]
    }))
    const workingPcurve = PcurveInterpolation.buildInterpolatedFromSamples(curve, workingSamples)
    const pcurve = workingPcurve
        ? {
              ...workingPcurve,
              controlPoints: workingPcurve.controlPoints.map(([u, v]) => [u, v / scale, 0]),
              workingUnitPcurve: workingPcurve,
              parameterScaleFactor: [1, scale],
              projectionEndpointUvs: [projectedSamples[0].uv, projectedSamples.at(-1).uv]
          }
        : null
    if (typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(options?.debugEdgeId ?? '')) {
        console.error(
            'DEBUG_PROJECTED_LINEAR_EXTRUSION_PCURVE',
            JSON.stringify({
                edgeId: options?.debugEdgeId ?? null,
                projectedSamples,
                workingSamples,
                pcurve,
                firstUv,
                lastUv,
                precision: options.modelPrecision,
                endpointProjectionSeeds: options.endpointProjectionSeeds
            })
        )
    }
    return pcurve
}

/**
 * Projects the second and penultimate samples before testing the endpoint chord.
 * Together with the two endpoints, these probes distinguish a full turn around
 * a periodic extrusion from a degenerate chord with coincident endpoints.
 *
 * @param {object} curve Source B-spline curve.
 * @param {object} surface Hosting extrusion.
 * @param {number[]} firstUv First endpoint, updated in place.
 * @param {number[]} lastUv Last endpoint, updated in place.
 * @param {object} options Projection settings and cached endpoint seeds.
 * @returns {{recompute: boolean, gap: number}|null} Periodic repair and the final line fitting projection gap.
 */
function adjustProjectedExtrusionPeriodicEndpoints(curve, surface, firstUv, lastUv, options) {
    const basis = surface.basisCurve
    if (!['circle', 'ellipse'].includes(basis?.type) && basis?.periodic !== true && basis?.parameterPeriodic !== true) {
        return null
    }
    const [first, last] = curve.domain
    const count = ProjectionCurveSamples.resolveOrderedSampleCount(curve)
    const step = (last - first) / (count - 1)
    const probes = [firstUv, null, null, lastUv]
    for (const [index, parameter] of [
        [1, first + step],
        [2, first + (count - 2) * step]
    ]) {
        probes[index] = PcurveProjectionWalk.resolveWalkUv(
            surface,
            curve,
            parameter,
            ProjectionCurveSamples.evaluateParametricPosition(curve, parameter),
            null,
            options
        )
    }
    const savedIndex = options.endpointProjectionSeeds?.[1] ? 3 : options.endpointProjectionSeeds?.[0] ? 0 : -1
    const saved = savedIndex === 3 ? options.endpointProjectionSeeds[1] : options.endpointProjectionSeeds?.[0]
    const domain = basis.domain ?? [0, Math.PI * 2]
    const recompute = BsplinePcurveWalk.unwrapEndpointProbes(probes, 0, domain[1] - domain[0], savedIndex, saved?.[0] ?? 0)
    const { workingSurface, scale } = WorkingExtrusionGeometry.buildExtrusion(surface, [], options)
    const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
    const uv = WorkingUv.read(probes[2], [1, scale]) ?? [probes[2][0], probes[2][1] * scale]
    const point = ProjectionCurveSamples.evaluateParametricPosition(workingCurve, first + (count - 2) * step)
    const projected = AnalyticGeometry.evaluateSurface(workingSurface, uv).position
    const residual = point.map((value, axis) => value - projected[axis])
    return { recompute, gap: Math.sqrt(residual[0] * residual[0] + residual[1] * residual[1] + residual[2] * residual[2]) }
}

/**
 * Samples the uniform projected UV walk on a linearly extruded surface.
 *
 * @param {object} curve B-spline rail or transferred line with its edge parameter range.
 * @param {object} surface Hosting linear-extrusion surface descriptor.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options={}] Projection options.
 * @param {number[][]} endpointUvs Endpoint projections after periodic repair.
 * @param {{recompute: boolean, gap: number}|null} endpointState Periodic repair decision and final probe gap, if available.
 * @returns {{parameter: number, uv: number[]}[]} Projected parameter samples.
 * @private
 */
function sampleInterpolatedProjectedLinearExtrusionCurveOnSurfaceUvs(curve, surface, options = {}, endpointUvs = [], endpointState = null) {
    const recompute = endpointState?.recompute ?? false
    const [domainStart, domainEnd] = curve.domain?.slice?.() ?? [0, 0]
    const domainLength = domainEnd - domainStart
    if (!Number.isFinite(domainLength) || Math.abs(domainLength) < 1e-9) {
        return []
    }

    const sampleCount = ProjectionCurveSamples.resolveOrderedSampleCount(curve)
    const parameterStep = domainLength / (sampleCount - 1)
    const parameters = Array.from({ length: sampleCount }, (_, sampleIndex) =>
        sampleIndex === 0 ? domainStart : sampleIndex === sampleCount - 1 ? domainEnd : domainStart + sampleIndex * parameterStep
    )
    const reverse = options.reverseProjectionWalk === true
    const { workingSurface, scale } = WorkingExtrusionGeometry.buildExtrusion(surface, [], options)
    const workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
    const splineBasis = surface.basisCurve.type === 'bspline_curve'
    const endpoints = splineBasis ? [domainStart, domainEnd].map((value) => ProjectionCurveSamples.evaluateParametricPosition(workingCurve, value)) : null
    const boundaryUvs = endpoints ? ExtrusionIsoProjection.resolveBoundaryIsoEndpoints(workingSurface, endpoints) : null
    /**
     * Reuses the chord endpoint unless periodic repair requested a new projection.
     * @param {number} index Zero-based index in the current sequence.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Endpoint.
     */
    const resolveEndpoint = (index, parameter) => {
        const iso = boundaryUvs?.[index]
        if (iso) {
            return WorkingUv.retain([iso[0], iso[1] / scale], iso, [1, scale])
        }
        if (!recompute && endpointUvs[index]) {
            return WorkingUv.clone(endpointUvs[index])
        }
        return PcurveProjectionWalk.resolveWalkUv(
            surface,
            curve,
            parameter,
            ProjectionCurveSamples.evaluateParametricPosition(curve, parameter),
            options.endpointProjectionSeeds?.[index] ?? null,
            options
        )
    }
    const initialUv = resolveEndpoint(reverse ? 1 : 0, reverse ? domainEnd : domainStart)
    const samples = []
    let seedUv = initialUv
    let previousAcceptedWorkingUv = null
    let previousGap = endpointState?.gap ?? null
    if (previousGap === null && endpoints) {
        // On a non-periodic surface, the final endpoint supplies the gap for
        // the first interior projection even if the walk proceeds backwards.
        const lastUv = WorkingUv.read(endpointUvs[1], [1, scale]) ?? [endpointUvs[1][0], endpointUvs[1][1] * scale]
        previousGap = Math.sqrt(PlanarGeometry.squaredDistance3D(endpoints[1], evaluateBsplineExtrusionAdaptorPoint(workingSurface, lastUv)))
    }

    for (let step = 0; step < sampleCount; step += 1) {
        const sampleIndex = reverse ? sampleCount - 1 - step : step
        const endpointIndex = sampleIndex === 0 ? 0 : 1
        const parameter = parameters[sampleIndex]
        const uv =
            step === 0
                ? initialUv
                : sampleIndex === 0 || sampleIndex === sampleCount - 1
                  ? resolveEndpoint(endpointIndex, parameter)
                  : PcurveProjectionWalk.resolveWalkUv(
                        surface,
                        curve,
                        parameter,
                        ProjectionCurveSamples.evaluateParametricPosition(curve, parameter),
                        seedUv,
                        { ...options, previousProjectionGap: previousGap }
                    )
        samples[sampleIndex] = { parameter, uv }
        const workingUv = WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale]
        const projected = splineBasis
            ? evaluateBsplineExtrusionAdaptorPoint(workingSurface, workingUv)
            : AnalyticGeometry.evaluateSurface(workingSurface, workingUv).position
        const target = ProjectionCurveSamples.evaluateParametricPosition(workingCurve, parameter)

        // Reusing an endpoint leaves the last chord probe's gap unchanged
        // for the first interior projection.
        if (step !== 0 || recompute) {
            previousGap = Math.sqrt(PlanarGeometry.squaredDistance3D(target, projected))
        }
        // Extrapolate UVs in working units. Scaling a document-space V hint
        // afterward changes the low bits of the next seed.
        const nextWorkingUv = PcurveProjectionWalk.projectContinuationUv(previousAcceptedWorkingUv, workingUv)
        previousAcceptedWorkingUv = workingUv
        seedUv = WorkingUv.retain([nextWorkingUv[0], nextWorkingUv[1] / scale], nextWorkingUv, [1, scale])
    }

    if (['circle', 'ellipse'].includes(surface.basisCurve.type) || surface.basisCurve.periodic || surface.basisCurve.parameterPeriodic) {
        // Project the raw sequence before correcting seam jumps. Choosing the final
        // seam branch early changes extrapolated seeds and fallback projection roots.
        const normalized = normalizeClosedProjectionWalk(
            {
                ...workingSurface,
                uDomain: surface.basisCurve.domain ?? [0, Math.PI * 2],
                vDomain: [-1000, 1000],
                uPeriodic: true
            },
            samples.map((sample) => ({
                ...sample,
                uv: WorkingUv.read(sample.uv, [1, scale]) ?? [sample.uv[0], sample.uv[1] * scale]
            })),
            {
                modelPrecision: Number(options.modelPrecision) * scale,
                closedAxes: [true, false],
                /**
                 * Evaluates point.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} XYZ position at the requested parameter.
                 */
                evaluatePoint: (parameter) => ProjectionCurveSamples.evaluateParametricPosition(workingCurve, parameter),
                /**
                 * Projects point.
                 * @param {unknown} point Point used for this evaluation or geometric test.
                 * @returns {number[]} Point.
                 */
                projectPoint: (point) =>
                    (surface.basisCurve.type === 'bspline_curve'
                        ? projectPointOnAnalyticExtrusion(workingSurface, point, Number(options.modelPrecision) * scale)?.uv
                        : undefined) ?? AnalyticGeometry.projectToSurface(workingSurface, point)
            }
        )
        return normalized.map((sample) => ({
            parameter: sample.parameter,
            uv: WorkingUv.retain([sample.uv[0], sample.uv[1] / scale], sample.uv, [1, scale])
        }))
    }

    const periodicAxes = ProjectionGeometry.resolvePeriodicAxes(surface)
    const unwrappedUvs = unwrapProjectedPeriodicAnalyticPcurveUvs(samples, periodicAxes)
    return samples.map((sample, sampleIndex) => {
        const uv = unwrappedUvs[sampleIndex]
        const workingUv = WorkingUv.read(sample.uv, [1, scale])
        return {
            parameter: sample.parameter,
            uv: workingUv ? WorkingUv.retain(uv, [uv[0], workingUv[1]], [1, scale]) : uv
        }
    })
}
