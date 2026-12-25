import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { ConeRange } from '../../bands/conical/cone-range.mjs'
import { BsplineRevolution } from '../../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurface } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { RevolutionBoundaryIso, unwrapRevolutionEndpointProbes, checkProjectedEndpointLineSamples } from './endpoints/line-check.mjs'
import { ProjectionCurveSamples, normalizeClosedProjectionWalk } from './extrusion-projection.mjs'
import { StraightPcurve } from './straight-pcurve.mjs'
import { PcurveInterpolation } from './pcurve-interpolation.mjs'
import { LineRevolutionGeometry, RevolutionTips } from '../../../../brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { PcurveProjectionWalk } from './interpolation-band-matrix.mjs'
import { ProjectionGeometry } from './derivative-state.mjs'
import { PeriodicUv } from '../../periodic/wire-domain.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { StepMeshingScope, resolveTransferredLineDirection } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { registerProjectionSurface } from '../../../../brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'

/** Projects degenerate curves and collects corresponding surface singularities. */
export class DegeneratePcurveSamples {
    /**
     * Unclamped surface point evaluation options shared by every evaluation in this class. The surface
     * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
     * @type {Readonly<{clampUv: false}>}
     */
    static #UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

    /**
     * Applies projection at a surface singularity on both ends of a projected sample walk.
     *
     * The solver first projects every source point, then repairs samples that lie on a collapsed surface
     * iso by copying the free UV coordinate from the first neighboring non-degenerate sample. This is
     * observable even for a single singular endpoint because its small projected residual participates
     * in later classifier and Delaunay predicates.
     *
     * @param {object} surface Hosting B-spline or conical surface in working units.
     * @param {object} curve Source curve in working units.
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {{modelPrecision?: number}} [options={}] Projection options.
     * @returns {void}
     * @internal
     */
    static projectSamples(surface, curve, samples, options = {}) {
        if ((samples?.length ?? 0) < 2) {
            return
        }

        DegeneratePcurveSamples.#projectDegeneratedCurveOnSurfaceEnd(surface, curve, samples, 0, 1, options)
        DegeneratePcurveSamples.#projectDegeneratedCurveOnSurfaceEnd(surface, curve, samples, samples.length - 1, -1, options)
    }

    /**
     * Collects collapsed surface boundaries and the tips of turned lines and circles in order of increasing gap.
     * @param {object} surface Support surface descriptor for this operation with `radius`, `semiAngle`, `uDomain`.
     * @param {number} precision Coincidence threshold in the current coordinate space.
     * @returns {{ freeAxis: number, position: unknown, fixedValue: unknown, gapSquared: number }[]} Projected surface singularities.
     */
    static collectProjectedSurfaceSingularities(surface, precision) {
        if (surface.type === 'sphere') {
            // Visit the north pole before the south pole. Use the face projection
            // tolerance to include nearby endpoints.
            return [Math.PI / 2, -Math.PI / 2].map((v) => ({
                freeAxis: 0,
                position: AnalyticGeometry.evaluateSurface(surface, [0, v]).position,
                fixedValue: v,
                gapSquared: 0
            }))
        }
        // The cone apex is a collapsed constant-V isoline even when the
        // natural V domain is unbounded.
        if (surface.type === 'cone') {
            const v = -surface.radius / Trigonometry.sin(surface.semiAngle)
            const position = ConeRange.evaluatePoint(surface, [0, v])
            return [{ freeAxis: 0, position, fixedValue: v, gapSquared: 0 }]
        }
        const domains = [surface?.uDomain, surface?.vDomain]
        const singularities = []
        for (let fixedAxis = 0; fixedAxis < 2; fixedAxis += 1) {
            const fixedDomain = domains[fixedAxis]
            const freeDomain = domains[1 - fixedAxis]
            if (!Array.isArray(fixedDomain) || !Array.isArray(freeDomain)) {
                continue
            }
            for (const fixed of fixedDomain) {
                /**
                 * Evaluates one boundary sample without clamping an already transferred UV.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {unknown} Value produced by the current operation.
                 */
                const at = (parameter) =>
                    DegeneratePcurveSamples.#evaluateDegenerateSurfacePoint(surface, fixedAxis === 0 ? [fixed, parameter] : [parameter, fixed])
                const first = at(freeDomain[0])
                const last = at(freeDomain[1])
                const position = at((freeDomain[0] + freeDomain[1]) / 2)
                const gapSquared = Math.max(
                    DegeneratePcurveSamples.#squaredPointDistance(first, last),
                    DegeneratePcurveSamples.#squaredPointDistance(position, first),
                    DegeneratePcurveSamples.#squaredPointDistance(position, last)
                )
                if (gapSquared <= precision * precision) {
                    singularities.push({ freeAxis: 1 - fixedAxis, position, fixedValue: fixed, gapSquared })
                }
            }
        }
        if (surface.type === 'surface_of_revolution') {
            for (const { parameter, position, gap } of RevolutionTips.collect(surface)) {
                const isKnown = singularities.some((known) => Vector3.squareDistance(known.position, position) <= precision * precision)
                if (gap <= precision && !isKnown) {
                    singularities.push({ freeAxis: 0, position, fixedValue: parameter, gapSquared: gap * gap })
                }
            }
        }
        singularities.sort((first, second) => first.gapSquared - second.gapSquared)
        return singularities
    }

    /**
     * Repairs one end of a projected walk when it lies on a collapsed surface iso.
     *
     * @param {object} surface Hosting B-spline or conical surface in working units.
     * @param {object} curve Source curve in working units.
     * @param {{parameter: number, uv: number[]}[]} samples Projected UV samples.
     * @param {number} endpointIndex Endpoint sample index.
     * @param {1|-1} step Walk direction toward the sample interior.
     * @param {{modelPrecision?: number}} options Projection options.
     * @returns {void}
     * @private
     */
    static #projectDegeneratedCurveOnSurfaceEnd(surface, curve, samples, endpointIndex, step, options) {
        const endpoint = samples[endpointIndex]
        const precision = Math.max(Number(options?.modelPrecision) || 0, 1e-7)
        const singularity = DegeneratePcurveSamples.#resolveProjectedEndpointSingularity(
            surface,
            DegeneratePcurveSamples.#evaluateSourcePoint(curve, endpoint.parameter),
            endpoint.uv,
            precision
        )
        if (!singularity) {
            return
        }
        const { freeAxis, position: singularPoint } = singularity
        const precisionSquared = precision * precision
        let neighborIndex = endpointIndex + step
        while (neighborIndex >= 0 && neighborIndex < samples.length) {
            const neighbor = samples[neighborIndex]
            const curvePoint = DegeneratePcurveSamples.#evaluateSourcePoint(curve, neighbor.parameter)
            const surfacePoint = DegeneratePcurveSamples.#evaluateDegenerateSurfacePoint(surface, neighbor.uv)
            if (
                DegeneratePcurveSamples.#squaredPointDistance(singularPoint, curvePoint) > precisionSquared &&
                DegeneratePcurveSamples.#squaredPointDistance(singularPoint, surfacePoint) > precisionSquared
            ) {
                break
            }
            neighborIndex += step
        }
        if (neighborIndex < 0 || neighborIndex >= samples.length) {
            const first = samples[0].uv[freeAxis]
            const last = samples.at(-1).uv[freeAxis]
            for (let index = 0; index < samples.length; index += 1) {
                samples[index].uv[freeAxis] = (first * (samples.length - 1 - index) + last * index) / (samples.length - 1)
            }
            return
        }

        const retainedCoordinate = samples[neighborIndex].uv[freeAxis]
        for (let sampleIndex = neighborIndex - step; sampleIndex !== endpointIndex - step; sampleIndex -= step) {
            samples[sampleIndex].uv[freeAxis] = retainedCoordinate
        }
    }

    /**
     * Selects the closest eligible boundary point in 3D for singular endpoint repair.
     *
     * @param {object} surface Hosting B-spline or conical surface.
     * @param {number[]} point Original 3D curve endpoint.
     * @param {number[]} uv Projected endpoint UV.
     * @param {number} precision Working tolerance.
     * @returns {{freeAxis: number, position: number[]}|null} Closest eligible singularity.
     * @private
     */
    static #resolveProjectedEndpointSingularity(surface, point, uv, precision) {
        const singularities = DegeneratePcurveSamples.collectProjectedSurfaceSingularities(surface, precision)
        let selected = null
        let minimum = Infinity
        for (const singularity of singularities) {
            let distance = DegeneratePcurveSamples.#squaredPointDistance(singularity.position, point)
            if (distance > precision * precision) {
                distance = Math.min(distance, DegeneratePcurveSamples.#squaredPointDistance(singularity.position, DegeneratePcurveSamples.#evaluateDegenerateSurfacePoint(surface, uv)))
            }
            if (distance <= precision * precision && distance < minimum) {
                selected = singularity
                minimum = distance
            }
        }
        return selected
    }

    /**
     * Evaluates the surface at the projected UV without clamping the parameters again.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {unknown} Value produced by the current degenerate surface point.
     */
    static #evaluateDegenerateSurfacePoint(surface, uv) {
        if (surface.type === 'cone') {
            return ConeRange.evaluatePoint(surface, uv)
        }
        if (surface.type === 'sphere') {
            return AnalyticGeometry.evaluateSurface(surface, uv).position
        }
        if (surface.type === 'surface_of_revolution') {
            return surface.basisCurve?.type === 'bspline_curve'
                ? BsplineRevolution.evaluateParametricPosition(surface, uv)
                : AnalyticGeometry.evaluateSurface(surface, uv).position
        }
        return (
            CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, DegeneratePcurveSamples.#UNCLAMPED_SURFACE_VALUE) ?? BsplineSurface.evaluatePoint(surface, uv, DegeneratePcurveSamples.#UNCLAMPED_SURFACE_VALUE)
        )
    }

    /**
     * Evaluates the original transferred curve before any singular-parameter repair.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Source point.
     */
    static #evaluateSourcePoint(curve, parameter) {
        return curve.type === 'bspline_curve' ? BsplineCurve.evaluateParametricPosition(curve, parameter) : CurveGeometry.evaluatePoint(curve, parameter)
    }

    /**
     * Computes squared 3D distance in component order.
     * @param {number[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredPointDistance(first, second) {
        const delta = first.map((value, axis) => value - second[axis])
        return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
    }
}

/**
 * Applies projection endpoint correction after the dense walk.
 * Unlike projection at a surface singularity, this pass uses each transferred vertex's tolerance,
 * then intersects successive projected chords with the endpoint's fixed-coordinate iso.
 * @param {object} surface Working support with its natural parameter domains.
 * @param {object} curve Transferred 3D curve.
 * @param {object[]} samples Mutable parameter/UV walk.
 * @param {object} options Projection and vertex tolerances.
 * @param {function(number[],number[]):number[]} project Continued surface projection.
 * @returns {void}
 */
function correctProjectedCurveExtremities(surface, curve, samples, options, project) {
    if (samples.length < 3) {
        return
    }
    const singularities = DegeneratePcurveSamples.collectProjectedSurfaceSingularities(surface, 1e-7)
    for (const singularity of singularities) {
        for (const [endpoint, direction] of [
            [0, 1],
            [samples.length - 1, -1]
        ]) {
            const point = value(curve, samples[endpoint].parameter)
            const delta = point.map((v, axis) => v - singularity.position[axis])
            const tolerance = options.computedProjectionEndpointTolerances?.[endpoint === 0 ? 0 : 1] ?? 1e-7
            if (Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > tolerance) {
                continue
            }
            const free = singularity.freeAxis,
                fixed = 1 - free
            const end = samples[endpoint].uv,
                finish = end[fixed]
            let first = samples[endpoint + 2 * direction].uv.slice()
            let second = samples[endpoint + direction].uv.slice()
            let firstParameter = samples[endpoint + 2 * direction].parameter
            let secondParameter = samples[endpoint + direction].parameter
            const endParameter = samples[endpoint].parameter
            if ((singularity.fixedValue > finish && second[fixed] > finish) || (singularity.fixedValue < finish && second[fixed] < finish)) {
                continue
            }
            if (Math.abs(end[free] - second[free]) <= 2 * Math.abs(second[free] - first[free])) {
                continue
            }
            let result = end.slice()
            result[free] = second[free]
            for (;;) {
                if (Math.abs(second[fixed] - finish) <= 2e-9) {
                    break
                }
                const delta = second.map((v, axis) => v - first[axis])
                const square = delta[0] * delta[0] + delta[1] * delta[1]
                if (square <= 1e-32) {
                    break
                }
                const magnitude = Math.sqrt(square)
                const chordDirection = delta.map((v) => v / magnitude)
                const isoDirection = free === 0 ? [1, 0] : [0, 1]
                result = intersectLines(end, isoDirection, first, chordDirection) ?? result
                const previous = first
                first = second
                firstParameter = secondParameter
                secondParameter = (firstParameter + endParameter) / 2
                if (Math.abs(secondParameter - firstParameter) <= 2e-9) {
                    break
                }
                second = project(value(curve, secondParameter), first).slice()
                const periodic = [surface.uPeriodic, surface.vPeriodic]
                for (let axis = 0; axis < 2; axis += 1) {
                    if (!periodic[axis]) {
                        continue
                    }
                    const domain = axis === 0 ? surface.uDomain : surface.vDomain
                    const period = domain[1] - domain[0]
                    while (second[axis] < first[axis] - period / 2) {
                        second[axis] += period
                    }
                    while (second[axis] > first[axis] + period / 2) {
                        second[axis] -= period
                    }
                }
                if (Math.abs(second[free] - first[free]) > 2 * Math.abs(first[free] - previous[free])) {
                    break
                }
            }
            samples[endpoint].uv = result
        }
    }
}

/**
 * Evaluates the supporting 3D curve without clamping its transferred interval.
 * @param {object} curve Curve descriptor with the parameterization used by this operation.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {number[]} Value.
 */
function value(curve, parameter) {
    return curve.type === 'bspline_curve' ? BsplineCurve.evaluateParametricPosition(curve, parameter) : CurveGeometry.evaluatePoint(curve, parameter)
}

/**
 * Computes the intersection of two unbounded lines using the second line's parameter.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {number[]} firstDirection First direction used by the operation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @param {unknown[]} secondDirection Second direction used by the operation.
 * @returns {unknown} Value produced by the current operation.
 */
function intersectLines(first, firstDirection, second, secondDirection) {
    const [x1, y1] = firstDirection,
        [x2, y2] = secondDirection
    const dx = second[0] - first[0],
        dy = second[1] - first[1]
    const determinant = y1 * x2 - x1 * y2
    // Angular tolerance shared with curve intersection transition classification.
    if (Math.abs(determinant) < 1e-15) {
        return null
    }
    const v = (dy * x1 - dx * y1) / determinant
    return second.map((coordinate, axis) => coordinate + v * secondDirection[axis])
}

/** Constructs the working revolved surface and interpolates its projected pcurve. */
export class RevolutionPcurveInterpolation {
    /**
     * Interpolates a cubic pcurve for a surface of revolution.
     *
     * Use the same uniform lattice of `23 + 22n` points as for NURBS supports.
     * Project after converting the STEP geometry into working units. Only line
     * and parabola basis parameters scale as lengths.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Surface-of-revolution descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options={}] Projection options.
     * @returns {object|null} Interpolated pcurve analogue.
     */
    static buildInterpolatedProjectedSurfaceOfRevolutionCurveOnSurface(curve, surface, options = {}) {
        let endpointProjection = null
        if (['bspline_curve', 'line', 'circle'].includes(surface.basisCurve?.type)) {
            endpointProjection = RevolutionPcurveInterpolation.#prepareBsplineRevolutionEndpointPcurve(curve, surface, options)
            if (endpointProjection?.pcurve) {
                return endpointProjection.pcurve
            }
        }
        const projectedSamples = RevolutionPcurveInterpolation.#sampleInterpolatedProjectedSurfaceOfRevolutionCurveOnSurfaceUvs(curve, surface, {
            ...options,
            endpointProjectionUvs: endpointProjection?.recompute ? null : endpointProjection?.endpoints,
            endpointProjectionRecompute: endpointProjection?.recompute
        })
        return PcurveInterpolation.buildInterpolatedFromSamples(curve, projectedSamples)
    }

    /**
     * Scales a surface-of-revolution descriptor into the millimetre working geometry.
     *
     * @param {object} surface Source-unit surface descriptor.
     * @param {number} scale Millimetres per source length unit.
     * @returns {object} Working surface descriptor.
     * @internal
     */
    static buildWorkingSurfaceOfRevolution(surface, scale) {
        const basis = surface.basisCurve
        const scaledBasis = { ...basis }
        if (Array.isArray(basis.origin)) {
            scaledBasis.origin = basis.origin.map((component) => component * scale)
        }
        if (Array.isArray(basis.controlPoints)) {
            scaledBasis.controlPoints = basis.controlPoints.map((point) => point.map((component) => component * scale))
        }
        for (const lengthProperty of ['radius', 'majorRadius', 'minorRadius', 'focalLength']) {
            if (Number.isFinite(basis[lengthProperty])) {
                scaledBasis[lengthProperty] = basis[lengthProperty] * scale
            }
        }
        // Scaling preserves parameters for B-splines, circles, ellipses and hyperbolas.
        // Line and parabola parameters scale with length.
        if ((basis.type === 'line' || basis.type === 'parabola') && Array.isArray(basis.domain)) {
            scaledBasis.domain = basis.domain.map((parameter) => parameter * scale)
        }
        return registerProjectionSurface(surface, {
            ...surface,
            origin: surface.origin.map((component) => component * scale),
            basisCurve: scaledBasis
        })
    }

    /**
     * Projects both ends of an edge, each together with the lattice point beside it.
     * A point on the axis belongs to every angle. An edge that runs to the tip of a turned line or circle keeps its angle up to there, as
     * on a cone or a sphere. The angle at which the preceding edge arrived does not matter.
     * @param {object} surface Revolution in working units.
     * @param {number[][]} points First, second, second to last and last lattice point of the edge in working units.
     * @param {(number[]|null)[]|null|undefined} seeds Projections of the preceding edge at the first and the last point.
     * @param {number} precision Projection precision in working units.
     * @returns {{uvs: number[][], recompute: boolean}|null} Projections of the four points within one period, and whether a jump between
     *     two periods was repaired. Null if a point has no projection.
     */
    static projectEnds(surface, points, seeds, precision) {
        const axis = Vector3.normalize(surface.zAxis)
        const hasTips = ['line', 'circle'].includes(surface.basisCurve.type)
        const onAxis = points.map(
            (point) => hasTips && Math.hypot(...Vector3.cross(Vector3.subtract(point, surface.origin), axis)) <= precision
        )
        // A tiny edge that does not leave the axis has no better angle than the projected one.
        const keepsAngle = [onAxis[0] && !onAxis[1], onAxis[3] && !onAxis[2]]
        const known = keepsAngle.map((keeps, end) => (keeps ? null : (seeds?.[end] ?? null)))
        const uvs = points.map((point, index) =>
            PcurveProjectionWalk.resolveWalkUv(surface, null, 0, point, index === 0 ? known[0] : index === 3 ? known[1] : null, {
                modelPrecision: precision
            })
        )
        if (uvs.some((uv) => !uv)) {
            return null
        }
        for (const [end, neighbor] of [
            [0, 1],
            [3, 2]
        ]) {
            if (keepsAngle[end === 0 ? 0 : 1]) {
                const [u, v] = uvs[neighbor]
                const turns = surface.basisCurve.type === 'circle' ? Math.round((uvs[end][1] - v) / (2 * Math.PI)) : 0
                uvs[end] = [u, uvs[end][1] - turns * 2 * Math.PI]
            }
        }
        return { uvs, recompute: unwrapRevolutionEndpointProbes(uvs, surface.basisCurve, known) }
    }

    /**
     * Retains line fitting's repaired endpoint projections even when its straight-line check rejects the trim.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {{ lengthUnitScale?: number, modelPrecision?: number }} options Optional overrides for this operation.
     * @returns {{ pcurve: unknown, endpoints: number[][], recompute: boolean }|null} B-spline revolution endpoint pcurve, or null when unavailable.
     */
    static #prepareBsplineRevolutionEndpointPcurve(curve, surface, options) {
        const scale = LengthUnitUtils.workingUnitScale(Number(options.lengthUnitScale) || 1)
        const workingCurve = RevolutionPcurveInterpolation.#scaleRevolutionProjectionCurve(curve, scale)
        const workingSurface = RevolutionPcurveInterpolation.buildWorkingSurfaceOfRevolution(surface, scale)
        const count = ProjectionCurveSamples.resolveOrderedSampleCount(curve)
        const [first, last] = curve.domain
        const step = (last - first) / (count - 1)
        const samples = Array.from({ length: count }, (unused, index) => {
            const parameter = index === count - 1 ? last : first + index * step
            return { parameter, point: ProjectionCurveSamples.evaluateParametricPosition(workingCurve, parameter) }
        })
        const precision = (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * scale
        const ends = RevolutionPcurveInterpolation.projectEnds(
            workingSurface,
            [0, 1, count - 2, count - 1].map((index) => samples[index].point),
            options.endpointProjectionSeeds,
            precision
        )
        if (!ends) {
            return null
        }
        const [firstUv, , , lastUv] = ends.uvs
        const check = checkProjectedEndpointLineSamples(workingSurface, firstUv, lastUv, samples, {
            modelPrecision: precision,
            lengthUnitScale: 1
        })
        return {
            pcurve: check.accepted ? StraightPcurve.buildOrderedPcurve(firstUv, lastUv, first, last) : null,
            endpoints: [firstUv, lastUv],
            recompute: ends.recompute
        }
    }

    /**
     * Samples the uniform working projection walk on a surface of revolution.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Surface-of-revolution descriptor.
     * @param {{lengthUnitScale?: number, modelPrecision?: number}} [options={}] Projection options.
     * @returns {{parameter: number, uv: number[]}[]} Projected parameter samples.
     * @private
     */
    static #sampleInterpolatedProjectedSurfaceOfRevolutionCurveOnSurfaceUvs(curve, surface, options = {}) {
        const [domainStart, domainEnd] = curve.domain?.slice?.() ?? [0, 0]
        const domainLength = domainEnd - domainStart
        if (!Number.isFinite(domainLength) || Math.abs(domainLength) < 1e-9) {
            return []
        }

        const workingUnitScale = RevolutionPcurveInterpolation.#resolveScale(options)
        const workingCurve = RevolutionPcurveInterpolation.#scaleRevolutionProjectionCurve(curve, workingUnitScale)
        const workingSurface = RevolutionPcurveInterpolation.buildWorkingSurfaceOfRevolution(surface, workingUnitScale)
        const sampleCount = ProjectionCurveSamples.resolveOrderedSampleCount(curve)
        const periodicAxes = ProjectionGeometry.resolvePeriodicAxes(surface)
        const samples = Array(sampleCount)
        const workingOptions = {
            ...options,
            modelPrecision: (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * workingUnitScale
        }
        const endpointIsoUvs = RevolutionBoundaryIso.resolveRevolutionBoundaryIsoEndpointUvs(
            workingSurface,
            [domainStart, domainEnd].map((parameter) => ProjectionCurveSamples.evaluateParametricPosition(workingCurve, parameter))
        )
        const isoSamples = RevolutionPcurveInterpolation.#sampleRevolutionIsoParameterWalk(workingSurface, workingCurve, endpointIsoUvs, sampleCount)
        if (isoSamples) {
            return isoSamples
        }
        // Project both endpoints before visiting the interior. A shared endpoint
        // seeds Newton refinement from the preceding UV. Keep those projections
        // even when the chord fails its distance test. Reprojecting would lose the
        // repaired seam branch and change both the fit and the next edge's cache.
        const endpoints =
            options.endpointProjectionUvs ??
            [domainStart, domainEnd].map((parameter, index) =>
                PcurveProjectionWalk.resolveWalkUv(
                    workingSurface,
                    workingCurve,
                    parameter,
                    ProjectionCurveSamples.evaluateParametricPosition(workingCurve, parameter),
                    options.endpointProjectionSeeds?.[index] ?? null,
                    workingOptions
                )
            )
        // Use the endpoint cache to choose the traversal direction while storing
        // the UV samples in increasing parameter order.
        const reverse = options.reverseProjectionWalk === true
        let seedUv = endpoints[reverse ? 1 : 0]
        let previousAcceptedUv = null

        // Curve point sampling divides the interval once, then
        // multiplies its step by the sample index. Dividing the index first moves
        // individual curve points and the interpolated pcurve knots by one ULP.
        const parameterStep = domainLength / (sampleCount - 1)
        for (let walkIndex = 0; walkIndex < sampleCount; walkIndex += 1) {
            const sampleIndex = reverse ? sampleCount - walkIndex - 1 : walkIndex
            const parameter =
                sampleIndex === 0 ? domainStart : sampleIndex === sampleCount - 1 ? domainEnd : domainStart + sampleIndex * parameterStep
            const point = ProjectionCurveSamples.evaluateParametricPosition(workingCurve, parameter)
            seedUv =
                sampleIndex === 0
                    ? (endpointIsoUvs[0] ?? endpoints[0])
                    : sampleIndex === sampleCount - 1
                      ? (endpointIsoUvs[1] ?? endpoints[1])
                      : PcurveProjectionWalk.resolveWalkUv(workingSurface, workingCurve, parameter, point, seedUv, workingOptions)
            samples[sampleIndex] = { parameter, uv: seedUv }
            const nextSeedUv = PcurveProjectionWalk.projectContinuationUv(previousAcceptedUv, seedUv)
            previousAcceptedUv = seedUv
            seedUv = nextSeedUv
        }

        const boundedSurface = RevolutionPcurveInterpolation.#limitToMeridian(workingSurface)
        const closedSurface = boundedSurface ?? { ...workingSurface, uDomain: [0, Math.PI * 2], uPeriodic: true }
        DegeneratePcurveSamples.projectSamples(closedSurface, workingCurve, samples, workingOptions)
        correctProjectedCurveExtremities(closedSurface, workingCurve, samples, workingOptions, (point, seed) =>
            PcurveProjectionWalk.resolveWalkUv(workingSurface, workingCurve, 0, point, seed, workingOptions)
        )
        if (boundedSurface) {
            const { basisCurve, vPeriodic } = boundedSurface
            const firstFromCache = Boolean(options.endpointProjectionSeeds?.[0]) && !endpointIsoUvs[0]
            return normalizeClosedProjectionWalk(boundedSurface, samples, {
                ...workingOptions,
                closedAxes: [true, vPeriodic || RevolutionPcurveInterpolation.#isClosedMeridian(basisCurve, boundedSurface.vDomain)],
                firstEndpointFromCache: firstFromCache,
                cachedFirstUv: options.endpointProjectionRecompute ? options.endpointProjectionSeeds?.[0] : endpoints[0],
                /**
                 * Evaluates the source trim in working units.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} XYZ position at the requested parameter.
                 */
                evaluatePoint: (parameter) => ProjectionCurveSamples.evaluateParametricPosition(workingCurve, parameter),
                /**
                 * Projects a point without continuing a previous sample.
                 * @param {number[]} point Point in working units.
                 * @returns {number[]} Surface parameters.
                 */
                projectPoint: (point) => PcurveProjectionWalk.resolveWalkUv(workingSurface, workingCurve, 0, point, null, workingOptions)
            })
        }
        const unwrappedUvs = PeriodicUv.unwrapCoordinates(
            samples.map((sample) => ({ uv: sample.uv })),
            periodicAxes
        )
        return samples.map((sample, sampleIndex) => ({
            parameter: sample.parameter,
            uv: unwrappedUvs[sampleIndex]
        }))
    }

    /**
     * Limits a revolved surface to one turn and to the length of its meridian.
     * @param {object} workingSurface Revolved surface in working units.
     * @returns {object|null} Surface with its natural domains, or null for a meridian whose ends are not corrected.
     */
    static #limitToMeridian(workingSurface) {
        const { basisCurve } = workingSurface
        if (!['bspline_curve', 'circle'].includes(basisCurve?.type)) {
            return null
        }
        const vPeriodic = ProjectionGeometry.resolveMeridianPeriod(basisCurve) !== null
        const vDomain = basisCurve.domain ?? [0, Math.PI * 2]
        return { ...workingSurface, uDomain: [0, Math.PI * 2], vDomain, uPeriodic: true, vPeriodic }
    }

    /**
     * Tells whether a projection can depend on the tolerances of the vertices. They limit the correction of an end at a pole, where a
     * parallel of the surface shrinks to a point on the axis.
     * @param {object} surface Revolved surface in source units.
     * @param {{lengthUnitScale?: number}} options Projection options.
     * @returns {boolean} False if the surface has no pole. True also for a descriptor that callers can still change.
     */
    static dependsOnVertexTolerances(surface, options) {
        const state = StepMeshingScope.getUnobservedGeometryState(surface)
        if (!state) {
            return true
        }
        const scale = RevolutionPcurveInterpolation.#resolveScale(options)
        if (state.revolutionPoles?.scale !== scale) {
            const workingSurface = RevolutionPcurveInterpolation.buildWorkingSurfaceOfRevolution(surface, scale)
            const bounded = RevolutionPcurveInterpolation.#limitToMeridian(workingSurface)
            const poles = DegeneratePcurveSamples.collectProjectedSurfaceSingularities(bounded ?? workingSurface, 1e-7)
            state.revolutionPoles = { scale, count: poles.length }
        }
        return state.revolutionPoles.count > 0
    }

    /**
     * Resolves the size of a source unit.
     * @param {{lengthUnitScale?: number}} options Projection options.
     * @returns {number} Positive number of working units for each source unit.
     */
    static #resolveScale(options) {
        return Math.max(Math.abs(LengthUnitUtils.workingUnitScale(Number(options?.lengthUnitScale) || 1)), 1e-12)
    }

    /**
     * Tests profile closure at the ends of the meridian.
     * For a B-spline, compare their separation at machine precision.
     * @param {object} basisCurve Meridian in working units.
     * @param {number[]} domain Natural parameter interval of the meridian.
     * @returns {boolean} Whether both ends meet.
     */
    static #isClosedMeridian(basisCurve, domain) {
        const ends = domain.map((parameter) => ProjectionCurveSamples.evaluateParametricPosition(basisCurve, parameter))
        return ends[0].reduce((sum, value, axis) => sum + (value - ends[1][axis]) ** 2, 0) <= Number.EPSILON
    }

    /**
     * Matches source and surface parameters exactly along a constant-U boundary.
     * The reversed branch uses the basis interval sum, including at trim endpoints.
     * @param {object} surface Working revolution.
     * @param {object} curve Source trim in working coordinates.
     * @param {number[][]} endpoints Natural boundary endpoint projections.
     * @param {number} count Interpolation lattice size.
     * @returns {object[]|null} Exact iso samples, or null when correspondence fails.
     */
    static #sampleRevolutionIsoParameterWalk(surface, curve, endpoints, count) {
        const basis = surface.basisCurve
        if (basis.type !== 'bspline_curve' || !endpoints.every(Array.isArray) || endpoints[0][0] !== endpoints[1][0]) {
            return null
        }
        const u = endpoints[0][0]
        const [first, last] = basis.domain
        if (!endpoints.every((uv) => uv[1] === first || uv[1] === last)) {
            return null
        }
        const forward = endpoints[1][1] > endpoints[0][1]
        const iso = { ...basis, controlPoints: LineRevolutionGeometry.rotateRevolutionMeridian(surface, basis.controlPoints, u) }
        const [from, to] = curve.domain
        const step = (to - from) / (count - 1)
        const samples = Array.from({ length: count }, (unused, index) => {
            const parameter = index === count - 1 ? to : from + index * step
            return { parameter, uv: [u, forward ? parameter : first + last - parameter] }
        })
        for (const sample of samples.slice(1, -1)) {
            const point = ProjectionCurveSamples.evaluateParametricPosition(curve, sample.parameter)
            const onIso = BsplineCurve.evaluateParametricPosition(iso, sample.uv[1], { clampParameter: false })
            const squareDistance = point.reduce((sum, value, axis) => sum + (value - onIso[axis]) ** 2, 0)
            if (squareDistance > 1e-14) {
                return null
            }
        }
        return samples
    }

    /**
     * Scales an analytic or spline trim before revolution projection.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `radius`, `controlPoints`, `origin`.
     * @param {number} scale Multiplier between the source and working coordinate spaces.
     * @returns {object} Value.
     */
    static #scaleRevolutionProjectionCurve(curve, scale) {
        if (curve.type === 'bspline_curve') {
            return { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
        }
        const scaled = { ...curve, origin: curve.origin.map((value) => value * scale) }
        if (curve.type === 'line') {
            scaled.direction = resolveTransferredLineDirection(curve, scale)
        }
        for (const length of ['radius', 'majorRadius', 'minorRadius', 'focalLength']) {
            if (Number.isFinite(curve[length])) {
                scaled[length] = curve[length] * scale
            }
        }
        return scaled
    }
}
