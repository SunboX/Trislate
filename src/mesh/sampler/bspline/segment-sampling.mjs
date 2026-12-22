import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
/**
 * Computes the enclosed angle between two unit vectors.
 *
 * @param {number[]} first First unit vector.
 * @param {number[]} second Second unit vector.
 * @returns {number} Enclosed angle in radians.
 * @private
 */
export function vectorAngle(first, second) {
    const dot = Math.max(-1, Math.min(1, first[0] * second[0] + first[1] * second[1] + first[2] * second[2]))
    return Math.acos(dot)
}

/**
 * Finds the closest B-spline parameter for one target point.
 *
 * @param {object} curve B-spline curve descriptor.
 * @param {number[]} point Target point.
 * @returns {number} Closest supported parameter value.
 * @private
 */
export function findClosestBsplineParameter(curve, point) {
    if (curve?.type === 'bspline_curve' && Array.isArray(curve.domain) && curve.domain.length >= 2) {
        const endpointParameters = [curve.domain[0], curve.domain[1]]
        for (const parameter of endpointParameters) {
            const endpoint = BsplineCurve.evaluatePoint(curve, parameter)
            const coordinateScale = Math.max(1, ...endpoint.map(Math.abs), ...(point ?? []).map(Math.abs))
            const roundoffTolerance = 64 * Number.EPSILON * coordinateScale
            if (CircularRailSampling.pointDistance(endpoint, point) <= roundoffTolerance) {
                return parameter
            }
        }
    }
    return CurveGeometry.findClosestParameter(curve, point)
}
