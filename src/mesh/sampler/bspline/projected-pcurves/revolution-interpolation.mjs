import { RevolutionBoundaryIso } from './endpoints/revolution-boundary-iso.mjs'
import { DegeneratePcurveSamples } from './projected-degenerate-samples.mjs'
import { ProjectionCurveSamples } from './projection-curve-samples.mjs'
import { StraightPcurve } from './straight-pcurve.mjs'
import { PcurveInterpolation } from './pcurve-interpolation.mjs'
import { unwrapRevolutionEndpointProbes } from './endpoints/revolution-probes.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { LineRevolutionGeometry } from '../../../../brep/surfaces/analytic/adaptors/line-revolution-parameters.mjs'
import { PcurveProjectionWalk } from './interpolation-band-matrix.mjs'
import { ProjectionGeometry } from './derivative-state.mjs'
import { PeriodicUv } from '../../periodic/uv-coordinates.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { checkProjectedEndpointLineSamples } from './endpoints/line-check.mjs'
import { correctProjectedCurveExtremities } from './projected-extremity-correction.mjs'
import { normalizeClosedProjectionWalk } from './closed-projection-walk.mjs'
import { resolveTransferredLineDirection } from '../../../../brep/transfer/line-direction.mjs'
import { registerProjectionSurface } from '../../../../brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'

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
        const projectionOptions = { ...options, modelPrecision: (Number(options.repairPrecision ?? options.modelPrecision) || 1e-7) * scale }
        const projected = [0, 1, count - 2, count - 1].map((index, probeIndex) =>
            PcurveProjectionWalk.resolveWalkUv(
                workingSurface,
                workingCurve,
                samples[index].parameter,
                samples[index].point,
                probeIndex === 0 || probeIndex === 3 ? options.endpointProjectionSeeds?.[probeIndex === 0 ? 0 : 1] : null,
                projectionOptions
            )
        )
        if (projected.some((uv) => !uv)) {
            return null
        }
        const recompute = unwrapRevolutionEndpointProbes(projected, workingSurface.basisCurve, options.endpointProjectionSeeds)
        const check = checkProjectedEndpointLineSamples(workingSurface, projected[0], projected[3], samples, {
            modelPrecision: projectionOptions.modelPrecision,
            lengthUnitScale: 1
        })
        return {
            pcurve: check.accepted ? StraightPcurve.buildOrderedPcurve(projected[0], projected[3], first, last) : null,
            endpoints: [projected[0], projected[3]],
            recompute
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

        const workingUnitScale = Math.max(Math.abs(LengthUnitUtils.workingUnitScale(Number(options?.lengthUnitScale) || 1)), 1e-12)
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

        if (['bspline_curve', 'circle'].includes(surface.basisCurve?.type)) {
            const { basisCurve } = workingSurface
            const vPeriodic = ProjectionGeometry.resolveMeridianPeriod(basisCurve) !== null
            const boundedSurface = {
                ...workingSurface,
                uDomain: [0, Math.PI * 2],
                vDomain: basisCurve.domain ?? [0, Math.PI * 2],
                uPeriodic: true,
                vPeriodic
            }
            DegeneratePcurveSamples.projectSamples(boundedSurface, workingCurve, samples, workingOptions)
            correctProjectedCurveExtremities(boundedSurface, workingCurve, samples, workingOptions, (point, seed) =>
                PcurveProjectionWalk.resolveWalkUv(workingSurface, workingCurve, 0, point, seed, workingOptions)
            )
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
        return {
            ...curve,
            origin: curve.origin.map((value) => value * scale),
            ...(curve.type === 'line' ? { direction: resolveTransferredLineDirection(curve, scale) } : {}),
            ...(curve.radius !== undefined ? { radius: curve.radius * scale } : {})
        }
    }
}
