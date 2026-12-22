import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { createPrivateBsplineCurvePointEvaluator } from '../../surfaces/bspline/curves/private-curve-point-evaluator.mjs'
import { projectPlanarCurvePoint } from './curve-point.mjs'
export { projectPlanarCurvePoint } from './curve-point.mjs'

/**
 * Constructs an exact planar pcurve for a B-spline.
 *
 * First project the 3D control points onto the plane
 * along its normal, then express the projected points in UV coordinates.
 * Even a nearly coplanar pole can change one ULP during the first projection.
 * The topological vertex and retained parameter remain separate during mesh evaluation.
 *
 * @param {object} curve Source B-spline curve.
 * @param {object} surface Plane descriptor.
 * @param {{adaptorBounds?: number[]}} [options={}] Retained 2D curve adaptor curve interval.
 * @param {object|null} [privateInput=null] Internal producer proof that projected data is private to serial byte-input meshing.
 * @returns {{pcurve: object, evaluateUv: (parameter: number) => number[]}} Exact projected evaluation.
 */
export function buildPlanarBsplinePcurve(curve, surface, options = {}, privateInput = null) {
    const pcurve = {
        ...curve,
        controlPoints: curve.controlPoints.map((point) => [
            ...projectPlanarCurvePoint(surface, projectSplinePoleOntoPlane(surface, point)),
            0
        ])
    }
    // Keep unsupported/private-expired queries on this adaptor's path.
    // Uniform polygon accumulation can evaluate beyond the retained endpoint.
    const privateValue = createPrivateBsplineCurvePointEvaluator(pcurve, privateInput, () => null)
    return {
        pcurve,
        /**
         * Uses local evaluation on the boundary and a cached polynomial in the interior.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
         */
        evaluateUv(parameter) {
            const bounds = options.adaptorBounds
            const isBoundary = Array.isArray(bounds) && (parameter === bounds[0] || parameter === bounds[1])
            const point = isBoundary
                ? BsplineCurve.evaluateParametricPosition(pcurve, parameter, { clampParameter: false, adaptorBounds: bounds })
                : (privateValue?.(parameter) ?? BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, bounds ?? null))
            return point.slice(0, 2)
        }
    }
}

/**
 * Applies point projection onto a plane before 2D pole projection.
 * @param {object} surface Working-coordinate plane frame.
 * @param {number[]} point Working-coordinate source spline pole.
 * @returns {number[]} Projected 3D pole, retaining dot/divide/add order.
 */
function projectSplinePoleOntoPlane(surface, point) {
    const normal = surface.zAxis
    const delta = surface.origin.map((value, axis) => value - point[axis])
    let alpha = delta[0] * normal[0] + delta[1] * normal[1] + delta[2] * normal[2]
    alpha /= normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]
    return point.map((value, axis) => value + alpha * normal[axis])
}
