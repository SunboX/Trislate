import { InterpolatedPcurveCopy, AnalyticPcurveInterpolation } from './analytic-pcurve-interpolation.mjs'
import { RevolutionPcurveInterpolation } from './revolution-interpolation.mjs'
import { ProjectionCurveSamples, buildInterpolatedProjectedLinearExtrusionCurveOnSurface } from './extrusion-projection.mjs'
import { BsplinePcurveWalk } from './projection-walk.mjs'
import { PcurveCache } from './cache/pcurve.mjs'
import { CylinderSplineFits } from './cache/cylinder-spline-fits.mjs'
import { PcurveProjectionWalk } from './interpolation-band-matrix.mjs'
import { IsoPcurve, ProjectedPcurveFit, ProjectedPcurveEvaluation } from './iso-pcurve.mjs'
import { ProjectionGeometry } from './derivative-state.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { TorusChordCache } from '../../torus/chord-cache.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { PeriodicUv } from '../../periodic/wire-domain.mjs'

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
        /**
         * Projects without a look at the retained results.
         * @returns {object|null} New pcurve.
         */
        const generate = () => PcurveApproximation.#buildProjectedPcurveInEvaluationScope(curve, surface, options, sourceCurve)
        if ((surface?.type === 'linear_extrusion' || surface?.type === 'surface_of_revolution') && !PcurveCache.isProjectionTracing()) {
            // Tolerances, shared edges and the mesh of a swept face ask for the same projection, partly without its defaults. It reads
            // nothing else from the options.
            const isRevolved = surface.type === 'surface_of_revolution'
            const seeds = options.endpointProjectionSeeds
            const inputs = {
                lengthUnitScale: Number(options.lengthUnitScale) || 1,
                modelPrecision: isRevolved ? (options.repairPrecision ?? options.modelPrecision) : options.modelPrecision,
                reverseProjectionWalk: options.reverseProjectionWalk === true,
                endpointProjectionSeeds: seeds?.[0] || seeds?.[1] ? seeds : null,
                previousProjectionGap: options.previousProjectionGap
            }
            // Only the pole of a revolved surface relates an end to the tolerance of its vertex.
            const isTolerant = isRevolved && RevolutionPcurveInterpolation.dependsOnVertexTolerances(surface, options)
            const tolerances = isTolerant ? (options.computedProjectionEndpointTolerances ?? null) : null
            return PcurveCache.resolvePcurve(curve, surface, options, generate, tolerances, inputs)
        }
        return PcurveCache.resolveBsplinePcurve(
            curve,
            surface,
            options,
            generate,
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

/** Selects and builds the curve-on-surface evaluators of projected curves. */
export class ProjectedCurveOnSurface {
    /**
     * Reports whether one B-spline edge should use the projected face-local curve-on-surface evaluator.
     *
     * @param {object} surface Hosting surface descriptor.
     * @param {{forceProjectedCurveOnSurface?: boolean}} [options] Evaluation options.
     * @returns {boolean} `true` when a projected curve-on-surface evaluator should be built.
     */
    static shouldUseEvaluation(surface, options = {}) {
        if (options.forceProjectedCurveOnSurface) {
            return true
        }

        return (
            surface?.type === 'linear_extrusion' ||
            surface?.type === 'surface_of_revolution' ||
            surface?.type === 'bspline_surface' ||
            surface?.type === 'cylinder' ||
            surface?.type === 'cone' ||
            surface?.type === 'sphere' ||
            surface?.type === 'torus'
        )
    }

    /**
     * Builds one face-local projected B-spline curve-on-surface evaluator.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {object} surface Hosting surface descriptor.
     * @param {{linearDeflection?: number, trimmedDomain?: number[]}} [options={}] Evaluation options.
     * @param {boolean} [ownerProjection=false] Whether the mesh owner supplied private topology repair projection settings.
     * @returns {{pcurve: object, evaluatePoint: (parameter: number) => number[], evaluateDerivativeState: (parameter: number) => {point: number[], tangent: number[], secondDerivative: number[]}, evaluateParameters: (parameter: number) => number[], evaluateUv: (parameter: number) => number[], resolveContinuityIntervals: (startParameter: number, endParameter: number) => number[]}|null} Projected curve-on-surface evaluation helpers.
     */
    static buildEvaluation(curve, surface, options = {}, ownerProjection = false) {
        if (curve?.type !== 'bspline_curve') {
            return null
        }

        const domain = ProjectedCurveOnSurface.#resolveEvaluationDomain(curve, options)
        if (
            domain && StepMeshingScope.getUnobservedGeometryState(curve) && StepMeshingScope.getUnobservedGeometryState(surface) &&
            Object.getOwnPropertyDescriptor(surface, 'type')?.value === 'torus'
        ) {
            const pcurve = PcurveApproximation.buildTrimmedToroidal(curve, surface, options, domain)
            return pcurve ? ProjectedCurveOnSurface.buildEvaluationFromPcurve(pcurve, surface) : null
        }
        const evaluationCurve = domain ? { ...curve, domain } : curve

        const pcurve =
            surface?.type === 'cone'
                ? AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve(evaluationCurve, surface, options)
                : PcurveApproximation.build(evaluationCurve, surface, options, ownerProjection ? curve : null)
        if (!pcurve) {
            return null
        }

        return ProjectedCurveOnSurface.buildEvaluationFromPcurve(pcurve, surface)
    }

    /**
     * Exposes the curve-on-surface contract of an already healed stored pcurve.
     * @param {object} pcurve Stored line or B-spline in source UV coordinates.
     * @param {object} surface Hosting support.
     * @returns {object} Cached adaptor, direct-curve and derivative evaluators.
     */
    static buildEvaluationFromPcurve(pcurve, surface) {
        return {
            pcurve,
            /**
             * Evaluates the pcurve in 3D on the supporting surface.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} XYZ position at the requested parameter.
             */
            evaluatePoint(parameter) {
                return ProjectedPcurveEvaluation.evaluatePoint(pcurve, surface, parameter)
            },
            /**
             * Evaluates the lifted curve and its first two derivatives.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {{ point: number[], tangent: number[], secondDerivative: number[] }} Derivative state.
             */
            evaluateDerivativeState(parameter) {
                return ProjectedPcurveEvaluation.evaluateDerivativeState(pcurve, surface, parameter)
            },
            /**
             * Evaluates the stored 2D curve directly for deflection tests.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Surface parameters at the requested position.
             */
            evaluateParameters(parameter) {
                return ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
            },
            /**
             * Evaluates UV coordinates using the pcurve adaptor.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv(parameter) {
                // Tessellation uses the adaptor's cached polynomial. The direct evaluator
                // above is still required for the 2D deflection probes.
                return ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
            },
            /**
             * Resolves continuity intervals.
             * @param {unknown} startParameter Start parameter used by the operation.
             * @param {unknown} endParameter End parameter used by the operation.
             * @returns {number[]} Continuity intervals.
             */
            resolveContinuityIntervals(startParameter, endParameter) {
                return ProjectedPcurveEvaluation.resolveContinuityIntervals(pcurve, surface, startParameter, endParameter)
            }
        }
    }

    /**
     * Finds the interval for reconstructing the pcurve of one face.
     * The edge trim can span only part of the underlying 3D curve. Keeping
     * that interval prevents endpoint drift on short B-spline seam edges.
     *
     * @param {object} curve B-spline edge curve descriptor.
     * @param {{trimmedDomain?: number[]}} [options] Evaluation options.
     * @returns {number[]|null} Fresh trimmed interval, or null to use the original basis descriptor.
     * @private
     */
    static #resolveEvaluationDomain(curve, options = {}) {
        const trimmedDomain = options?.trimmedDomain
        if (!Array.isArray(trimmedDomain) || trimmedDomain.length < 2) {
            return null
        }

        const lower = Math.min(trimmedDomain[0], trimmedDomain[1])
        const upper = Math.max(trimmedDomain[0], trimmedDomain[1])
        if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper - lower <= 1e-18) {
            return null
        }

        if (Math.abs((curve?.domain?.[0] ?? lower) - lower) <= 1e-18 && Math.abs((curve?.domain?.[1] ?? upper) - upper) <= 1e-18) {
            return null
        }

        return [lower, upper]
    }

    /**
     * Interpolates one projected UV from the retained source-parameter walk sequence.
     *
     * Interpolate four adjacent `(t, u, v)` samples before refining the projection.
     * Even on an isoline, the varying coordinate can depend nonlinearly on the
     * source parameter.
     *
     * @param {{parameter: number, uv: number[]}[]} projectedSamples Adaptive projected UV samples.
     * @param {object} surface Hosting surface descriptor.
     * @param {number} parameter Source-curve parameter.
     * @returns {number[]} Interpolated face-local UV coordinates.
     * @internal
     */
    static interpolateSequenceUv(projectedSamples, surface, parameter) {
        if ((projectedSamples?.length ?? 0) === 0) {
            return [0, 0]
        }

        let sampleIndex = ProjectedCurveOnSurface.#resolveSequenceBracketIndex(projectedSamples, parameter)
        const currentSample = projectedSamples[sampleIndex]
        const nextSample = projectedSamples[Math.min(sampleIndex + 1, projectedSamples.length - 1)]
        if ((projectedSamples?.length ?? 0) < 4 || Math.abs(parameter - (currentSample?.parameter ?? parameter)) <= 1e-7) {
            return currentSample?.uv?.slice?.() ?? [0, 0]
        }
        if (Math.abs(parameter - (nextSample?.parameter ?? parameter)) <= 1e-7) {
            return nextSample?.uv?.slice?.() ?? [0, 0]
        }

        if (sampleIndex === 0) {
            sampleIndex = 1
        } else if (sampleIndex > projectedSamples.length - 3) {
            sampleIndex = projectedSamples.length - 3
        }

        const firstSample = projectedSamples[sampleIndex - 1]
        const secondSample = projectedSamples[sampleIndex]
        const thirdSample = projectedSamples[sampleIndex + 1]
        const fourthSample = projectedSamples[sampleIndex + 2]
        const x1 = firstSample.parameter
        const x2 = secondSample.parameter
        const x3 = thirdSample.parameter
        const x4 = fourthSample.parameter
        const y1 = firstSample.uv
        const y2 = secondSample.uv
        const y3 = thirdSample.uv
        const y4 = fourthSample.uv
        const firstSlope = [(y1[0] - y2[0]) / (x1 - x2), (y1[1] - y2[1]) / (x1 - x2)]
        const secondSlope = [(y2[0] - y3[0]) / (x2 - x3), (y2[1] - y3[1]) / (x2 - x3)]
        const thirdSlope = [(y3[0] - y4[0]) / (x3 - x4), (y3[1] - y4[1]) / (x3 - x4)]
        const secondDiff12 = [(firstSlope[0] - secondSlope[0]) / (x1 - x3), (firstSlope[1] - secondSlope[1]) / (x1 - x3)]
        const secondDiff23 = [(secondSlope[0] - thirdSlope[0]) / (x2 - x4), (secondSlope[1] - thirdSlope[1]) / (x2 - x4)]
        const thirdDiff = [(secondDiff12[0] - secondDiff23[0]) / (x1 - x4), (secondDiff12[1] - secondDiff23[1]) / (x1 - x4)]

        const interpolatedUv = [
            y1[0] + (parameter - x1) * (firstSlope[0] + (parameter - x2) * (secondDiff12[0] + (parameter - x3) * thirdDiff[0])),
            y1[1] + (parameter - x1) * (firstSlope[1] + (parameter - x2) * (secondDiff12[1] + (parameter - x3) * thirdDiff[1]))
        ]

        if (surface?.type === 'linear_extrusion') {
            return interpolatedUv
        }

        return PeriodicUv.unwrapCoordinates(
            [{ uv: currentSample?.uv ?? interpolatedUv }, { uv: interpolatedUv }],
            ProjectionGeometry.resolvePeriodicAxes(surface)
        )[1]
    }

    /**
     * Resolves the retained-sequence interval that brackets one source parameter.
     *
     * @param {{parameter: number, uv: number[]}[]} projectedSamples Adaptive projected UV samples.
     * @param {number} parameter Source-curve parameter.
     * @returns {number} Bracketing sample index.
     * @private
     */
    static #resolveSequenceBracketIndex(projectedSamples, parameter) {
        for (let sampleIndex = 0; sampleIndex < projectedSamples.length - 1; sampleIndex += 1) {
            if (parameter >= projectedSamples[sampleIndex].parameter && parameter <= projectedSamples[sampleIndex + 1].parameter) {
                return sampleIndex
            }
        }

        return Math.max(projectedSamples.length - 2, 0)
    }

    /**
     * Solves one 2x2 linear system defined by the supplied matrix rows.
     *
     * @param {number[]} firstRow First matrix row.
     * @param {number[]} secondRow Second matrix row.
     * @param {number[]} rightHandSide Right-hand-side vector.
     * @returns {number[]} Solved vector.
     * @internal
     */
    static solve2x2(firstRow, secondRow, rightHandSide) {
        const determinant = (firstRow?.[0] ?? 0) * (secondRow?.[1] ?? 0) - (firstRow?.[1] ?? 0) * (secondRow?.[0] ?? 0)
        if (Math.abs(determinant) <= 1e-12) {
            return [0, 0]
        }

        return [
            ((rightHandSide?.[0] ?? 0) * (secondRow?.[1] ?? 0) - (firstRow?.[1] ?? 0) * (rightHandSide?.[1] ?? 0)) / determinant,
            ((firstRow?.[0] ?? 0) * (rightHandSide?.[1] ?? 0) - (rightHandSide?.[0] ?? 0) * (secondRow?.[0] ?? 0)) / determinant
        ]
    }
}
