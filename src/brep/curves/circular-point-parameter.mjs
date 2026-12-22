import { InverseTrigonometry } from '../surfaces/analytic/numeric/inverse-trigonometry.mjs'
import { CurveGeometry } from '../surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'

/** Projects points onto full and trimmed circles and resolves angles at the periodic seam. */
export class CircularCurveParameters {
    /**
     * Projects a vertex onto the circle plane and normalizes its radial direction.
     * Compute the signed angle with arcsine near parallel or opposite directions and
     * arccosine elsewhere. The branch affects rounding near the seam. Dividing the
     * linear tolerance of 1e-7 working units by the radius gives the angular tolerance.
     *
     * @param {object} circle Analytic circle descriptor.
     * @param {number[]} point Vertex coordinates.
     * @returns {number} Circle angle in [0, 2π), or zero for an axial point.
     */
    static projectPointParameter(circle, point) {
        let parameter = CircularCurveParameters.projectPointAngle(circle, point)
        if (parameter === null) {
            return 0
        }
        if (parameter < 0) {
            parameter += Math.PI * 2
        }
        const angularTolerance = 1e-7 / circle.radius
        return parameter <= angularTolerance || Math.PI * 2 - parameter <= angularTolerance ? 0 : parameter
    }

    /**
     * Selects the closest circle parameter for a STEP vertex. If snapping the radial angle
     * to the seam places the point outside transfer tolerance, also test the unsnapped
     * angle from the in-plane direction. The unsnapped angle wins equal-distance ties.
     * @param {object} circle Circle in transferred working units.
     * @param {number[]} point Vertex in working units.
     * @param {number} precision STEP transfer precision in working units.
     * @returns {number} Selected increasing-period circle parameter.
     */
    static projectTransferParameter(circle, point, precision) {
        const initial = CircularCurveParameters.projectPointParameter(circle, point)
        /**
         * Measures the error between the circle and the original vertex.
         * @param {number} parameter Trial angle in radians.
         * @returns {number} Squared Euclidean distance in working units.
         */
        const squareDistance = (parameter) => {
            const value = CurveGeometry.evaluatePoint(circle, parameter)
            const delta = value.map((coordinate, axis) => coordinate - point[axis])
            return Vector3.dot(delta, delta)
        }
        const initialDistance = squareDistance(initial)
        if (Math.sqrt(initialDistance) <= precision) {
            return initial
        }
        // A double cross product removes the axial component before computing the signed angle.
        const delta = point.map((value, axis) => value - circle.origin[axis])
        const normal = circle.zAxis
        const projected = Vector3.cross(normal, Vector3.cross(delta, normal))
        const modulus = Math.sqrt(Vector3.dot(projected, projected))
        if (!(modulus > 0)) {
            return initial
        }
        let parameter = CircularCurveParameters.directionAngleWithReference(circle.xAxis, projected.map((value) => value / modulus), normal)
        if (parameter < -2.2250738585072014e-308) {
            parameter += Math.PI * 2
        }
        if (parameter < 0) {
            parameter = 0
        }
        return initialDistance < squareDistance(parameter) ? initial : parameter
    }

    /**
     * Wraps the projected angle into the period beginning at the lower trim and tests both bounds.
     * @param {object} circle Circle descriptor in working units.
     * @param {number[]} point Point to project.
     * @param {number} first Lower trimmed parameter.
     * @param {number} last Upper trimmed parameter.
     * @param {number} [precision=1e-7] Linear tolerance in working units, converted to radians using the radius.
     * @returns {number|null} Minimum parameter inside the interval, or null.
     */
    static projectPointParameterInRange(circle, point, first, last, precision = 1e-7) {
        let parameter = CircularCurveParameters.projectPointAngle(circle, point, precision)
        if (parameter === null) {
            return null
        }
        const upper = first + Math.PI * 2
        const period = upper - first
        const tolerance = precision / circle.radius
        let lower = first
        lower -= Math.floor((lower - first) / period) * period
        if (upper - lower < tolerance) {
            lower -= period
        }
        parameter -= Math.floor((parameter - lower) / period) * period
        if (parameter - lower < tolerance) {
            parameter += period
        }
        if (Math.abs(parameter - Math.PI * 2 - first) < tolerance) {
            parameter = first
        }
        return first - parameter < tolerance && parameter - last < tolerance ? parameter : null
    }

    /**
     * Computes the signed circle extremum angle before periodic interval adjustment.
     * @param {object} circle Circle descriptor.
     * @param {number[]} point Point to project.
     * @param {number} [precision=1e-7] Minimum radial distance needed to determine a direction.
     * @returns {number|null} Signed minimum angle, or null at the circle axis.
     */
    static projectPointAngle(circle, point, precision = 1e-7) {
        const delta = point.map((value, axis) => value - circle.origin[axis])
        const axialDistance = -Vector3.dot(delta, circle.zAxis)
        const projected = point.map((value, axis) => value + circle.zAxis[axis] * axialDistance - circle.origin[axis])
        const modulus = Math.sqrt(Vector3.dot(projected, projected))
        if (modulus < precision) {
            return null
        }
        const direction = projected.map((value) => value / modulus)
        let parameter = CircularCurveParameters.directionAngleWithReference(circle.xAxis, direction, circle.zAxis)
        if (parameter + Math.PI < 1e-12) {
            parameter = -Math.PI
        } else if (parameter - Math.PI > -1e-12) {
            parameter = Math.PI
        }
        return parameter
    }

    /**
     * Computes the angle between unit directions, taking its sign from the cross product and orientation axis.
     *
     * @param {number[]} first First unit direction.
     * @param {number[]} second Second unit direction.
     * @param {number[]} reference Orientation reference direction.
     * @returns {number} Signed reference angle.
     */
    static directionAngleWithReference(first, second, reference) {
        const cross = [
            first[1] * second[2] - first[2] * second[1],
            first[2] * second[0] - first[0] * second[2],
            first[0] * second[1] - first[1] * second[0]
        ]
        const cosine = Vector3.dot(first, second)
        const sine = Math.sqrt(Vector3.dot(cross, cross))
        const angle =
            cosine > -0.70710678118655 && cosine < 0.70710678118655
                ? InverseTrigonometry.acos(cosine)
                : cosine < 0
                  ? Math.PI - InverseTrigonometry.asin(sine)
                  : InverseTrigonometry.asin(sine)
        return Vector3.dot(cross, reference) >= 0 ? angle : -angle
    }
}
