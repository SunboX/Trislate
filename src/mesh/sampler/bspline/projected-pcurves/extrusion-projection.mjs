import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { ExtrusionIsoProjection, projectPointOnAnalyticExtrusion } from '../../../../brep/surfaces/analytic/adaptors/swept-surfaces.mjs'
import { WorkingExtrusionGeometry } from '../../extrusion/working-geometry.mjs'
import { StraightPcurve } from './straight-pcurve.mjs'
import { WorkingTangentialCurve } from '../rails/working-tangential-curve.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { WorkingUv } from '../../geometry/working-point.mjs'
import { BsplinePcurveWalk } from './projection-walk.mjs'
import { PcurveInterpolation } from './pcurve-interpolation.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { PcurveProjectionWalk } from './interpolation-band-matrix.mjs'
import { ProjectionGeometry } from './derivative-state.mjs'
import { evaluateBsplineExtrusionAdaptorPoint } from '../../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { checkProjectedEndpointLine } from './endpoints/line-check.mjs'
import { BsplineSurfaceExtrema } from '../../../../brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { resolveBsplineSurfaceClosure } from '../../../../brep/surfaces/bspline/surface-domain.mjs'

/**
 * Shared options for evaluating source samples without clamping their parameters.
 * @type {Readonly<{clampParameter: false}>}
 */
const UNCLAMPED_POINT = Object.freeze({ clampParameter: false })

/** Computes surface projection sample counts and evaluates the corresponding curve points. */
export class ProjectionCurveSamples {
    /**
     * Samples the intervals between principal B-spline knots. Auxiliary knots used
     * for periodic evaluation do not count. Trimming leaves the principal knots intact.
     * @param {object} curve Source B-spline descriptor.
     * @param {number} firstParameter Increasing lower source parameter.
     * @param {number} lastParameter Increasing upper source parameter.
     * @returns {{parameter:number, point:number[]}[]} 3D curve point lattice.
     */
    static sampleBoundary(curve, firstParameter, lastParameter) {
        const count = ProjectionCurveSamples.resolveOrderedSampleCount(curve, firstParameter, lastParameter)
        const step = (lastParameter - firstParameter) / (count - 1)
        const samples = []
        for (let index = 0; index < count; index += 1) {
            const parameter = index === 0 ? firstParameter : index === count - 1 ? lastParameter : firstParameter + index * step
            samples.push({ parameter, point: ProjectionCurveSamples.evaluateParametricPosition(curve, parameter, UNCLAMPED_POINT) })
        }
        return samples
    }

    /**
     * Builds a 3D sample lattice for reuse throughout a single projection.
     *
     * The chord probes, distance test, boundary isoline search and interpolation
     * all need the same 3D positions.
     * Those consumers call {@link BsplineCurve.evaluateParametricPosition} with its default clamp to the
     * curve domain. On a nonperiodic curve without a parameter period every station already lies in
     * `[domain[0], domain[1]]`, the first and last exactly at the bounds, so the clamp returns each
     * parameter unchanged and the unclamped lattice holds bitwise the same points. Periodic
     * parameterizations normalize before clamping and keep their own evaluations.
     *
     * @param {object|null|undefined} curve Working B-spline curve whose domain is the projected interval.
     * @returns {{parameter: number, point: number[]}[]|null} The lattice of {@link ProjectionCurveSamples.sampleBoundary}
     * over the full domain, or null when the consumers' clamped evaluations are not provably identical. Consumers
     * only read the returned records.
     */
    static sampleSharedBoundary(curve) {
        const domain = curve?.domain
        if (curve?.type !== 'bspline_curve' || curve.periodic === true || curve.parameterPeriodic === true || !Array.isArray(domain)) {
            return null
        }
        const first = domain[0]
        const last = domain[1]
        if (typeof first !== 'number' || typeof last !== 'number' || !(last - first >= 1e-9)) {
            return null
        }
        return ProjectionCurveSamples.sampleBoundary(curve, first, last)
    }

    /**
     * Counts strict intersections of the trim interval with the principal knot spans.
     * Curve point sampling applies no tolerance to this count.
     * @param {object} curve Transferred source curve.
     * @param {number} [firstParameter] First trim parameter in curve order.
     * @param {number} [lastParameter] Last trim parameter in curve order.
     * @returns {number} Number of ordered source stations.
     */
    static resolveOrderedSampleCount(curve, firstParameter = curve?.domain?.[0] ?? 0, lastParameter = curve?.domain?.[1] ?? 0) {
        let knots = curve?.knots
        if (!knots) {
            knots = [...new Set((curve?.knotVector ?? []).filter(Number.isFinite))]
            if (curve?.periodic === true && curve?.knotVector?.length) {
                const first = curve.knotVector[curve.degree]
                const last = curve.knotVector.at(-curve.degree - 1)
                knots = knots.filter((value) => value >= first && value <= last)
            }
        }
        let usedKnots = 0
        for (let index = 0; index + 1 < knots.length; index += 1) {
            if (knots[index + 1] > firstParameter && knots[index] < lastParameter) {
                usedKnots += 1
            }
        }
        // Start with 23 points. Each additional group shares one endpoint and adds 22 points.
        let count = 23
        const degree = Math.max(Number(curve?.degree) || 1, 1)
        while (count < usedKnots * (degree + 1)) {
            count += 22
        }
        return count
    }

    /**
     * Evaluates the source curve at a projection sample.
     * @param {object} curve Transferred analytic or B-spline curve.
     * @param {number} parameter Edge parameter.
     * @param {object} [options] B-spline point evaluation options.
     * @returns {number[]} Point on the curve.
     */
    static evaluateParametricPosition(curve, parameter, options) {
        return curve.type === 'bspline_curve' ? BsplineCurve.evaluateParametricPosition(curve, parameter, options) : CurveGeometry.evaluatePoint(curve, parameter)
    }
}

/**
 * Finds the nearest periodic translation, retaining half-period ties.
 * @param {number} value Coordinate to place.
 * @param {number} target Desired period center.
 * @param {number} period Parameter period.
 * @returns {number} Whole-period translation.
 */
export function adjustProjectedParameterByPeriod(value, target, period) {
    const difference = value - target
    const distance = Math.abs(difference)
    const size = Math.abs(period)
    if (distance <= 0.5 * size) {
        return 0
    }
    if (size < 1e-100) {
        return difference
    }
    return (difference > 0 ? -size : size) * Math.floor(distance / size + 0.5)
}

/**
 * Unwraps one directed projected pcurve walk without re-centering its full-period branch.
 *
 * The solver stores the projected interpolation sequence in source-parameter order. For a closed
 * curve that traverses an entire periodic axis, minimizing the final axis span can move the branch
 * cut through a pole and corrupt the interpolated pcurve. Neighbor-to-neighbor unwrapping retains
 * the endpoint branch chosen by the projection walk and therefore the traversal direction.
 *
 * @param {{uv: number[]}[]} samples Ordered projected pcurve samples.
 * @param {boolean[]} periodicAxes Periodicity flags for each UV axis.
 * @returns {number[][]} Direction-preserving unwrapped UVs.
 */
export function unwrapProjectedPeriodicAnalyticPcurveUvs(samples, periodicAxes) {
    const uvs = samples.map((sample) => sample.uv.slice())
    for (let index = 1; index < uvs.length; index += 1) {
        for (let axis = 0; axis < periodicAxes.length; axis += 1) {
            if (!periodicAxes[axis]) {
                continue
            }
            const previous = uvs[index - 1][axis]
            const current = uvs[index][axis]
            if (Math.abs(current - previous) > Math.PI) {
                // Reconstruct the period from the interval bounds. Using a fixed 2π can
                // change the last bits at the closing seam.
                uvs[index][axis] = AnalyticPcurveProjection.computedInPeriod(current, previous - Math.PI, previous + Math.PI)
            }
        }
    }
    return uvs
}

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

/**
 * Projects a conic onto an extrusion in working units. The endpoint chord test supplies
 * independent endpoint projections. Interior samples extrapolate the preceding raw UVs
 * before the periodic coordinates are normalized.
 * @param {object} curve Transferred circular or elliptic 3D curve descriptor.
 * @param {object} surface Transferred analytic extrusion.
 * @param {object[]} source Uniform parameter/point lattice with global endpoint projections.
 * @param {number[][]} probes Endpoint and interior probes after periodic repair.
 * @param {boolean} recompute Whether line fitting requires endpoint recomputation.
 * @param {object} settings Working projection precision and predecessor endpoint cache.
 * @returns {object[]} Interpolation lattice after periodic normalization.
 */
export function sampleAnalyticExtrusionProjectionWalk(curve, surface, source, probes, recompute, settings) {
    const precision = Number(settings.modelPrecision) > 0 ? Number(settings.modelPrecision) : 1e-7
    const samples = []
    let seed = null
    let previous = null
    // The chord test visits the penultimate probe last. Reusing the first endpoint
    // preserves that gap for the first interior projection.
    let gap = pointDistance(source.at(-2).point, AnalyticGeometry.evaluateSurface(surface, probes[2]).position)
    for (let step = 0; step < source.length; step += 1) {
        const index = settings.reverseProjectionWalk === true ? source.length - 1 - step : step
        const sample = source[index]
        const endpoint = index === 0 || index === source.length - 1
        let uv = endpoint ? (recompute ? sample.uv : probes[index === 0 ? 0 : 3]).slice() : null
        if (!uv && seed) {
            uv = BsplineSurfaceExtrema.refinePointToLinearExtrusionFromSeed(surface, sample.point, seed, { precision })
            if (uv) {
                const distance = pointDistance(sample.point, AnalyticGeometry.evaluateSurface(surface, uv).position)
                // Seeded surface projection guards Newton with the previous gap.
                if (distance - (1e-7 + 1000 * gap) > 1e-7) {
                    const iso = ExtrusionIsoProjection.refineFromIsoCurves(surface, sample.point, uv, precision)
                    if (distance >= iso.distance) {
                        uv = iso.uv
                    }
                }
            }
        }
        uv ??= projectPointOnAnalyticExtrusion(surface, sample.point, precision)?.uv ?? sample.uv
        samples[index] = { ...sample, uv }
        if (step !== 0 || recompute) {
            gap = pointDistance(sample.point, AnalyticGeometry.evaluateSurface(surface, uv).position)
        }
        seed = previous ? uv.map((value, axis) => 2 * value - previous[axis]) : uv.slice()
        previous = uv
    }
    const evaluatePoint = curve.type === 'circle' ? AnalyticGeometry.evaluateCirclePoint : AnalyticGeometry.evaluateEllipsePoint
    return normalizeClosedProjectionWalk(
        { ...surface, uDomain: surface.basisCurve.domain ?? [0, Math.PI * 2], vDomain: [-1000, 1000], uPeriodic: true },
        samples,
        {
            modelPrecision: precision,
            closedAxes: [true, false],
            firstEndpointFromCache: !!settings.endpointProjectionSeeds?.[0],
            cachedFirstUv: settings.endpointProjectionSeeds?.[0],
            /**
             * Evaluates the source conic at a seam probe.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ position at the requested parameter.
             */
            evaluatePoint: (parameter) => evaluatePoint(curve, parameter),
            /**
             * Projects a seam probe onto the extrusion.
             * @param {number[]} point 3D position in working units.
             * @returns {number[]} Surface coordinates of the projected point.
             */
            projectPoint: (point) =>
                projectPointOnAnalyticExtrusion(surface, point, precision)?.uv ?? AnalyticGeometry.projectToSurface(surface, point)
        }
    )
}

/**
 * Computes the Euclidean distance by accumulating squared offsets in XYZ order.
 * @param {number[]} first First point in working units.
 * @param {number[]} last Second point in working units.
 * @returns {number} Euclidean distance between the two XYZ points.
 */
function pointDistance(first, last) {
    const x = first[0] - last[0]
    const y = first[1] - last[1]
    const z = first[2] - last[2]
    return Math.sqrt(x * x + y * y + z * z)
}

/**
 * Reports whether the solver abandons continuation beside a C0 B-spline knot.
 *
 * If the seed lies within linear tolerance of a knot on a C0 axis, restart with
 * an independent point projection. This avoids a Newton step across a derivative
 * discontinuity.
 *
 * The check runs once per continuation sample, so it reads the descriptor fields directly and scans
 * the multiplicity and knot arrays by index instead of building per-call axis records and slices.
 *
 * @param {{uDegree?: number, vDegree?: number, uKnots?: ArrayLike<number>, vKnots?: ArrayLike<number>,
 *     uMultiplicities?: ArrayLike<number>, vMultiplicities?: ArrayLike<number>}|null|undefined} surface
 *     Hosting B-spline surface descriptor. It is read only.
 * @param {number[]|null} previousUv Retained continuation seed. It is read only.
 * @returns {boolean} `true` when the next point must use the global projector.
 */
export function shouldRestartProjectedBsplineSurfaceWalkAtC0Knot(surface, previousUv) {
    if (!Array.isArray(previousUv) || previousUv.length < 2) {
        return false
    }

    // Both axes are read before either is tested, in U-then-V field order.
    const uValue = previousUv[0]
    const uDegree = surface?.uDegree
    const uKnots = surface?.uKnots
    const uMultiplicities = surface?.uMultiplicities
    const vValue = previousUv[1]
    const vDegree = surface?.vDegree
    const vKnots = surface?.vKnots
    const vMultiplicities = surface?.vMultiplicities

    return isSeedOnC0AxisKnot(uValue, uDegree, uKnots, uMultiplicities) || isSeedOnC0AxisKnot(vValue, vDegree, vKnots, vMultiplicities)
}

/**
 * Tests one parametric axis for a C0 interior knot and a retained seed lying on any knot of that axis.
 *
 * An interior knot whose multiplicity reaches the degree makes the axis C0. The first and last
 * multiplicities belong to the boundary knots and are skipped. Once the axis is C0, every knot,
 * boundary knots included, is compared with the seed using linear tolerance.
 *
 * @param {number} value Seed coordinate on this axis.
 * @param {number|null|undefined} degree Polynomial degree of this axis; missing or non-numeric values count as zero.
 * @param {ArrayLike<number>|null|undefined} knots Distinct knot values of this axis; missing means none.
 * @param {ArrayLike<number>|null|undefined} multiplicities Multiplicity per distinct knot; missing means none.
 * @returns {boolean} `true` when the axis is C0 and the seed is within coincidenceTolerance of one of its knots.
 */
function isSeedOnC0AxisKnot(value, degree, knots, multiplicities) {
    const axisDegree = Math.max(Number(degree) || 0, 0)
    let hasC0InteriorKnot = false
    if (multiplicities != null) {
        const interiorEnd = multiplicities.length - 1
        for (let index = 1; index < interiorEnd; index += 1) {
            if (Number(multiplicities[index]) >= axisDegree) {
                hasC0InteriorKnot = true
                break
            }
        }
    }
    if (!hasC0InteriorKnot || knots == null) {
        return false
    }

    // Linear tolerance
    const coincidenceTolerance = 1e-7
    const knotCount = knots.length
    for (let index = 0; index < knotCount; index += 1) {
        if (Math.abs(Number(knots[index]) - value) < coincidenceTolerance) {
            return true
        }
    }

    return false
}

/**
 * Unwraps a projected sample sequence on a closed surface in working units.
 * Geometric closure is independent of the STEP periodic/closed flags. The solver
 * checks midpoint projections before interpreting a large UV jump as a seam.
 * @param {object} surface Working support and natural parameter bounds.
 * @param {object[]} input Source-ordered raw projected samples.
 * @param {object} options Precision, cache state, optional closed axes and projection callbacks.
 * @returns {object[]} Stored interpolation samples, including midpoint insertions.
 */
export function normalizeClosedProjectionWalk(surface, input, options = {}) {
    const samples = input.map((sample) => ({ ...sample, uv: sample.uv.slice() }))
    if (!samples.length) {
        return samples
    }
    const precision = Number(options.modelPrecision) > 0 ? Number(options.modelPrecision) : 1e-7
    const closed = options.closedAxes ?? [0, 1].map((axis) => resolveBsplineSurfaceClosure(surface, axis, precision).closed)
    const cached = options.firstEndpointFromCache === true
    for (let axis = 0; axis < 2; axis += 1) {
        if (!closed[axis]) {
            continue
        }
        const [lower, upper] = axis === 0 ? surface.uDomain : surface.vDomain
        const period = upper - lower
        if (!(period > 0)) {
            continue
        }
        let first = samples[0].uv[axis]
        if (!cached) {
            while (first < lower) {
                first += period
            }
            while (first > upper) {
                first -= period
            }
            samples[0].uv[axis] = first
        }
        const periodic = axis === 0 ? surface.uPeriodic : surface.vPeriodic
        const saved = options.cachedFirstUv?.[axis]
        if (periodic && cached && Number.isFinite(saved)) {
            let minimum = lower
            let maximum = upper
            while (minimum > saved) {
                minimum -= period;
                maximum -= period
            }
            while (maximum < saved) {
                minimum += period;
                maximum += period
            }
            first = AnalyticPcurveProjection.computedInPeriod(first, minimum, maximum)
            samples[0].uv[axis] = first
        }
        const state = { adjust: false }
        let previous = first
        let minimum = first
        let maximum = first
        for (let index = 1; index < samples.length; index += 1) {
            let current = samples[index].uv[axis]
            if (Math.abs(current - previous) > period / 2) {
                const result = resolveSeamJump(samples, index, axis, period, previous, state, options)
                index = result.index
                current = result.coordinate
            }
            previous = current
            if (minimum > current) {
                minimum = current
            } else if (maximum < current) {
                maximum = current
            }
        }
        if (!cached) {
            const midpoint = 0.5 * (minimum + maximum)
            const shift = midpoint > upper ? -period : midpoint < lower ? period : 0
            if (shift !== 0) {
                for (const sample of samples) {
                    sample.uv[axis] += shift
                }
            }
        }
    }
    if (closed[1]) {
        adjustClosedVSeam(samples, surface.vDomain)
    }
    return samples
}

/**
 * Inserts a projected midpoint or shifts the current UV across a seam.
 * @param {{parameter:number, uv:number[]}[]} samples Projected sequence to update in place.
 * @param {number} index Zero-based index in the current sequence.
 * @param {number} axis Axis used by the operation.
 * @param {number} period Period in the current parameter space.
 * @param {number} previous Previous scalar in the calculation.
 * @param {{ adjust: boolean }} state Working state shared by this operation.
 * @param {object} options Optional overrides for this operation with `evaluatePoint`, `projectPoint`.
 * @returns {{ index:number, coordinate:number }} Updated sequence position and unwrapped coordinate.
 */
function resolveSeamJump(samples, index, axis, period, previous, state, options) {
    const current = samples[index].uv[axis]
    const corrected = AnalyticPcurveProjection.computedInPeriod(current, previous - period / 2, previous + period / 2)
    const tolerance = 1e-7 * period // Scale the linear tolerance by the parameter period.
    if (!state.adjust) {
        const previousParameter = samples[index - 1].parameter
        const currentParameter = samples[index].parameter
        let parameter = (previousParameter + currentParameter) / 2
        let point = options.evaluatePoint(parameter)
        let uv = options.projectPoint(point)
        const projected = AnalyticPcurveProjection.computedInPeriod(uv[axis], previous - period / 2, previous + period / 2)
        const first = Math.min(previous, corrected)
        const last = Math.max(previous, corrected)
        if (last - first <= tolerance || first <= projected && projected <= last) {
            state.adjust = true
        } else {
            let success = true
            let firstParameter = previousParameter
            let lastParameter = currentParameter
            while (Math.abs(uv[axis] - previous) >= period / 2 - tolerance || Math.abs(current - uv[axis]) >= period / 2 - tolerance) {
                if (parameter - firstParameter <= 1e-9 || lastParameter - parameter <= 1e-9) {
                    success = false
                    break
                }
                if (Math.abs(uv[axis] - previous) >= period / 2 - tolerance) {
                    lastParameter = (firstParameter + lastParameter) / 2
                } else {
                    firstParameter = (firstParameter + lastParameter) / 2
                }
                parameter = (firstParameter + lastParameter) / 2
                point = options.evaluatePoint(parameter)
                uv = options.projectPoint(point)
            }
            if (success) {
                samples.splice(index, 0, { parameter, point, uv })
                index += 1
            } else {
                state.adjust = true
            }
        }
    }
    if (state.adjust) {
        samples[index].uv[axis] = corrected
    }
    return { index, coordinate: state.adjust ? corrected : current }
}

/**
 * Applies the V-closed seam adjustment after both periodic coordinate walks.
 * @param {object[]} samples Samples used by the operation.
 * @param {[number, number]} domain V-domain bounds used to translate between equivalent seam coordinates.
 * @returns {void} Updates the selected V values in the sample chain in place.
 */
function adjustClosedVSeam(samples, [lower, upper]) {
    for (let index = 1; index < samples.length; index += 1) {
        const previous = samples[index - 1].uv
        const current = samples[index].uv
        if (Math.abs(current[1] - previous[1]) <= (upper - lower) / 2) {
            continue
        }
        const choices = [[previous, lower], [previous, upper], [current, lower], [current, upper]]
        let selected = choices[0]
        let distance = Math.abs(selected[0][1] - selected[1])
        for (const choice of choices.slice(1)) {
            const candidate = Math.abs(choice[0][1] - choice[1])
            if (candidate < distance) {
                selected = choice;
                distance = candidate
            }
        }
        selected[0][1] = selected[1]
    }
}
