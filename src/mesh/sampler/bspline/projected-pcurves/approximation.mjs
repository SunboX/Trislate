import { InterpolatedPcurveCopy } from './interpolated-pcurve-copy.mjs'
import { RevolutionPcurveInterpolation } from './revolution-interpolation.mjs'
import { ProjectionCurveSamples } from './projection-curve-samples.mjs'
import { BsplinePcurveWalk } from './projection-walk.mjs'
import { AnalyticPcurveInterpolation, buildInterpolatedProjectedLinearExtrusionCurveOnSurface } from './analytic-pcurve-interpolation.mjs'
import { PcurveCache } from './cache/pcurve.mjs'
import { CylinderSplineFits } from './cache/cylinder-spline-fits.mjs'
import { PcurveProjectionWalk } from './interpolation-band-matrix.mjs'
import { IsoPcurve, ProjectedPcurveFit } from './iso-pcurve.mjs'
import { ProjectionGeometry } from './derivative-state.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { TorusChordCache } from '../../torus/chord-cache.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/** Builds and samples B-spline approximations to projected pcurves. */
export class PcurveApproximation {
    static #keyableTrimSources = new WeakMap()

    /**
     * Generates one pcurve while retaining its point-independent surface evaluator state.
     *
     * Surface analysis owns the point-to-surface distance extrema grid throughout the projection walk. The
     * existing evaluator scope likewise retains only exact surface lattice/basis data; target
     * distances, projection seeds, endpoint state and pcurve fitting remain per-call values.
     * @param {object} curve Source B-spline curve.
     * @param {object} surface Hosting surface.
     * @param {object} [options={}] Projection options.
     * @param {object|null} [sourceCurve=null] Original STEP curve before a private owner evaluation trimmed its domain.
     * @returns {object|null} Generated pcurve.
     */
    static build(curve, surface, options = {}, sourceCurve = null) {
        return PcurveCache.resolveBsplinePcurve(
            curve,
            surface,
            options,
            () => PcurveApproximation.#buildProjectedPcurveInEvaluationScope(curve, surface, options, sourceCurve),
            null,
            options,
            true,
            StepMeshingScope.getUnobservedGeometryState(surface) ? InterpolatedPcurveCopy.createProjectedSpline : null
        )
    }

    /**
     * Projects a trimmed B-spline onto a torus. The cloned adaptor owns the trim interval
     * and shares the original poles, weights and knots.
     * @param {object} source Complete source B-spline before applying the effective edge trim.
     * @param {object} surface Toroidal support in the same coordinate frame.
     * @param {object} options Repair precision, units and ordered endpoint hints from the owner.
     * @param {number[]} domain Effective ascending trim calculated for this occurrence.
     * @returns {object|null} Independently writable stored pcurve, or null when generation fails.
     */
    static buildTrimmedToroidal(source, surface, options, domain) {
        const trimmed = { ...source, domain }
        const state = StepMeshingScope.getUnobservedGeometryState(source)
        if (
            !state || !StepMeshingScope.getUnobservedGeometryState(surface) || Object.getOwnPropertyDescriptor(surface, 'type')?.value !== 'torus' ||
            !PcurveApproximation.#isExactTrimCopy(state, source, trimmed)
        ) {
            return PcurveApproximation.build(trimmed, surface, options)
        }
        return PcurveApproximation.#buildProjectedBsplineCurveOnSurfaceApproximationInScope(trimmed, surface, options, null, source)
    }

    /**
     * Checks that ordinary spread preserved the entire private descriptor except its explicitly replaced domain.
     * The STEP ownership state guarantees the original remains unchanged during this synchronous import.
     * @param {object} state Unobserved lifetime of the original STEP curve.
     * @param {object} source Transferred basis geometry.
     * @param {object} trimmed Fresh adaptor constructed by this producer.
     * @returns {boolean} Whether the source token and effective domain identify the whole private copy.
     */
    static #isExactTrimCopy(state, source, trimmed) {
        const prior = PcurveApproximation.#keyableTrimSources.get(state)
        if (prior !== undefined) {
            return prior
        }
        const keys = Reflect.ownKeys(source)
        const copied = Reflect.ownKeys(trimmed)
        const complete = Object.getPrototypeOf(source) === Object.prototype && keys.length === copied.length && keys.every((key, index) => {
            const original = Object.getOwnPropertyDescriptor(source, key)
            return typeof key === 'string' && key === copied[index] && original.enumerable && Object.hasOwn(original, 'value') &&
                (key === 'domain' || Object.is(original.value, trimmed[key]))
        })
        PcurveApproximation.#keyableTrimSources.set(state, complete)
        return complete
    }

    /**
     * Resolves the control-point count used for one stored projected pcurve approximation.
     *
     * On B-spline surfaces, start with 23 samples and add groups of 22 until the
     * count reaches at least the number of active knot intervals times (degree + 1).
     * Cubic interpolation adds two poles for the endpoint tangent constraints.
     * Other surfaces use the source curve's control-point count.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @returns {number} Target control-point count.
     */
    static resolveControlPointCount(curve, surface) {
        if (surface?.type === 'bspline_surface') {
            return ProjectionCurveSamples.resolveOrderedSampleCount(curve) + 2
        }

        return curve?.controlPoints?.length ?? 0
    }

    /**
     * Samples the UV walk used to fit one stored projected pcurve approximation.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} controlPointCount Target pcurve control-point count.
     * @param {{linearDeflection?: number}} [options] Evaluation options.
     * @returns {{parameter: number, uv: number[]}[]} UV samples used for approximation.
     */
    static sampleUvs(curve, surface, controlPointCount, options = {}) {
        if (surface?.type === 'bspline_surface') {
            return BsplinePcurveWalk.sampleExactProjectedPcurveUvs(curve, surface, options)
        }

        return PcurveProjectionWalk.sampleUvs(curve, surface, options)
    }

    /**
     * Retains the pcurve generated for a torus during one mesh operation.
     * Projected line construction tests the ordered endpoint cache at all four
     * probes. The whole cache, both seeds, working scale and precision therefore belong to the key.
     * @param {object} curve Source spline descriptor including its trimmed domain, poles, knots and weights.
     * @param {object} surface Transferred torus in the same coordinate frame as the spline.
     * @param {object} options Working precision, units and endpoint continuation from the owning wire.
     * @param {object|null} [basis=null] Verified private source with all the same coefficients before this adaptor's trim.
     * @returns {object|null} Independently mutable projected pcurve, or null if interpolation fails.
     */
    static #projectToroidalSpline(curve, surface, options, basis = null) {
        if (
            curve.type !== 'bspline_curve' ||
            !PcurveCache.getPreparedTransferStorage() ||
            !StepMeshingScope.getUnobservedGeometryState(surface) ||
            TorusChordCache.isCollectingProbes() ||
            !options || Object.getPrototypeOf(options) !== Object.prototype ||
            Reflect.ownKeys(options).some((key) => !Object.hasOwn(Object.getOwnPropertyDescriptor(options, key), 'value'))
        ) {
            return AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve(curve, surface, options)
        }
        return PcurveCache.resolvePcurve(
            basis ?? curve, surface, options,
            () => AnalyticPcurveInterpolation.buildInterpolatedToroidalPcurve(curve, surface, options),
            basis ? ['toroidal-bspline-interpolation', curve.domain] : 'toroidal-bspline-interpolation'
        )
    }

    /**
     * Runs a cache miss while retaining the surface's evaluator workspace.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} options Optional overrides for this operation.
     * @param {object|null} sourceCurve Original STEP curve supplied by the owner evaluator.
     * @returns {object|null} Value produced by the current projected pcurve in evaluation scope.
     */
    static #buildProjectedPcurveInEvaluationScope(curve, surface, options, sourceCurve) {
        return surface?.type === 'bspline_surface'
            ? withBsplineSurfaceEvaluationContext(surface, () =>
                  PcurveApproximation.#buildProjectedBsplineCurveOnSurfaceApproximationInScope(curve, surface, options, sourceCurve)
              )
            : PcurveApproximation.#buildProjectedBsplineCurveOnSurfaceApproximationInScope(curve, surface, options, sourceCurve)
    }

    /**
     * Applies pcurve generation inside the caller's optional evaluator scope.
     * @param {object} curve Source B-spline curve.
     * @param {object} surface Hosting surface.
     * @param {object} options Projection options.
     * @param {object|null} sourceCurve Original STEP curve supplied by the owner evaluator.
     * @param {object|null} [toroidalBasis=null] Verified basis for a toroidal adaptor trimmed by this producer.
     * @returns {object|null} Generated pcurve.
     * @private
     */
    static #buildProjectedBsplineCurveOnSurfaceApproximationInScope(curve, surface, options, sourceCurve, toroidalBasis = null) {
        const controlPoints = curve?.controlPoints ?? []
        if (controlPoints.length === 0) {
            return null
        }

        const degree = IsoPcurve.resolveApproximationDegree(curve, surface)
        const domain = curve.domain?.slice?.() ?? [0, 0]

        if (surface?.type === 'bspline_surface') {
            const interpolatedPcurve = BsplinePcurveWalk.buildInterpolatedProjectedPcurve(curve, surface, options)
            if (interpolatedPcurve) {
                return interpolatedPcurve
            }
        }

        if (surface?.type === 'linear_extrusion') {
            const interpolatedPcurve = buildInterpolatedProjectedLinearExtrusionCurveOnSurface(curve, surface, options)
            if (interpolatedPcurve) {
                return interpolatedPcurve
            }
        }

        if (surface?.type === 'surface_of_revolution') {
            const interpolatedPcurve = RevolutionPcurveInterpolation.buildInterpolatedProjectedSurfaceOfRevolutionCurveOnSurface(curve, surface, options)
            if (interpolatedPcurve) {
                return interpolatedPcurve
            }
        }

        if (surface?.type === 'cylinder') {
            const interpolatedPcurve = sourceCurve
                ? CylinderSplineFits.resolve(sourceCurve, surface, curve.domain, options, (capture) =>
                      AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve(curve, surface, options, capture)
                  )
                : AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve(curve, surface, options)
            if (interpolatedPcurve) {
                return interpolatedPcurve
            }
        }

        if (surface?.type === 'cone') {
            const interpolatedPcurve = AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(curve, surface, options)
            if (interpolatedPcurve) {
                return interpolatedPcurve
            }
        }

        if (surface?.type === 'sphere') {
            const interpolatedPcurve = AnalyticPcurveInterpolation.buildInterpolatedSphericalPcurve(curve, surface, options)
            if (interpolatedPcurve) {
                return interpolatedPcurve
            }
        }

        if (surface?.type === 'torus') {
            const interpolatedPcurve = PcurveApproximation.#projectToroidalSpline(curve, surface, options, toroidalBasis)
            if (interpolatedPcurve) {
                return interpolatedPcurve
            }
        }

        const fallbackControlUvs = ProjectionGeometry.resolveControlUvs(curve, surface)
        if (fallbackControlUvs.length !== controlPoints.length) {
            return null
        }

        if (surface?.type === 'plane') {
            return {
                type: 'bspline_curve',
                degree,
                controlPoints: fallbackControlUvs.map((uv) => [uv[0], uv[1], 0]),
                knotVector: curve.knotVector.slice(),
                weights: curve.weights?.slice?.() ?? null,
                domain
            }
        }

        const controlPointCount = PcurveApproximation.resolveControlPointCount(curve, surface)
        const knotVector = ProjectionGeometry.buildOpenUniformKnots(controlPointCount, degree, domain)
        const projectedSamples = PcurveApproximation.sampleUvs(curve, surface, controlPointCount, options)
        const derivativeConstraints = IsoPcurve.resolveEndpointDerivatives(curve, surface, projectedSamples)
        if (projectedSamples.length < controlPointCount) {
            return {
                type: 'bspline_curve',
                degree,
                controlPoints: fallbackControlUvs.map((uv) => [uv[0], uv[1], 0]),
                knotVector,
                weights: null,
                domain
            }
        }

        const controlUvs = ProjectedPcurveFit.fitUvs(projectedSamples, controlPointCount, degree, knotVector, derivativeConstraints)
        if (controlUvs.length !== controlPointCount) {
            return {
                type: 'bspline_curve',
                degree,
                controlPoints: fallbackControlUvs.map((uv) => [uv[0], uv[1], 0]),
                knotVector,
                weights: null,
                domain
            }
        }

        return {
            type: 'bspline_curve',
            degree,
            controlPoints: controlUvs.map((uv) => [uv[0], uv[1], 0]),
            knotVector,
            weights: null,
            domain
        }
    }
}
export { buildInterpolatedProjectedLinearExtrusionCurveOnSurface, unwrapProjectedPeriodicAnalyticPcurveUvs } from './analytic-pcurve-interpolation.mjs'

export { BsplinePcurveWalk } from './projection-walk.mjs'
export { AnalyticPcurveInterpolation } from './analytic-pcurve-interpolation.mjs'
export { PcurveInterpolation } from './pcurve-interpolation.mjs'
export { RevolutionPcurveInterpolation } from './revolution-interpolation.mjs'
export { ProjectionCurveSamples } from './projection-curve-samples.mjs'
