import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'

/**
 * Exposes the stored adaptor and raw curve evaluations used by tessellation.
 * Curve tessellation uses cached coefficients. Segment refinement evaluates the stored pcurve directly.
 * @param {object} pcurve Retained line or B-spline pcurve after shape healing.
 * @returns {object|null} Pcurve evaluation contract, or null for an unsupported representation.
 */
export function buildRetainedPcurveEvaluation(pcurve) {
    if (pcurve?.type === 'line') {
        return {
            pcurve,
            /**
             * Evaluates UV.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv: (parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter),
            /**
             * Evaluates UV.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} UV.
             */
            evaluateParameters: (parameter) => StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
        }
    }
    if (pcurve?.type !== 'bspline_curve') {
        return null
    }
    return {
        pcurve,
        /**
         * Evaluates UV.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv: (parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter),
        /**
         * Evaluates UV.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} UV.
         */
        evaluateParameters: (parameter) => ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
    }
}
