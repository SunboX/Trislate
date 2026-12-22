import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { PcurveApproximation } from './approximation.mjs'
import { AnalyticPcurveInterpolation } from './analytic-pcurve-interpolation.mjs'
import { PeriodicUv } from '../../periodic/uv-coordinates.mjs'
import { ProjectedPcurveEvaluation } from './iso-pcurve.mjs'
import { ProjectionGeometry } from './derivative-state.mjs'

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
