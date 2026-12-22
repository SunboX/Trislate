import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { AnalyticSurfacePosition } from '../../../../brep/surfaces/analytic/position.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { createBsplineOnSurfaceAdaptor } from './bspline-on-surface-adaptor.mjs'

/**
 * Evaluates the selected surface evaluator on its original working support.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {number[]|undefined} uv Point in the support surface’s UV parameter space.
 * @param {{ clampUv: boolean }} evaluation Evaluation used by the operation.
 * @returns {number[]|null} Value, or null when unavailable.
 */
export function sharedParameterSurfacePoint(surface, uv, evaluation) {
    return surface.type === 'bspline_surface'
        ? CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, evaluation)
        : AnalyticSurfacePosition.evaluateCylinderPosition(surface, uv[0], uv[1])
}

/**
 * Evaluates curve-on-surface tangent evaluation on the retained support.
 * @param {object} surface Support surface descriptor for this operation with `radius`, `zAxis`, `xAxis`.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `domain`.
 * @returns {{ point: Function, derivative: Function, state: Function }|{ derivative(parameter: unknown): unknown }|null} Value, or null when unavailable.
 */
export function sharedParameterSurfaceAdaptor(surface, pcurve) {
    if (surface.type === 'bspline_surface') {
        return createBsplineOnSurfaceAdaptor(surface, pcurve)
    }
    if (surface.type !== 'cylinder') {
        return null
    }
    return {
        /**
         * Matches first-order cylinder evaluation then curve-on-surface tangent evaluation.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {unknown} Value produced by the current operation.
         */
        derivative(parameter) {
            const [uv, tangent] = BsplineCurve.evaluateDerivatives(pcurve, parameter, 1, {
                clampParameter: false,
                adaptorBounds: pcurve.domain
            })
            const [sine, cosine] = Trigonometry.sinCos(uv[0])
            const a1 = surface.radius * cosine
            const a2 = surface.radius * sine
            return surface.zAxis.map((v, axis) => tangent[0] * (-a2 * surface.xAxis[axis] + a1 * surface.yAxis[axis]) + tangent[1] * v)
        }
    }
}
