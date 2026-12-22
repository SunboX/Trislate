/** Evaluates parabola points, derivatives, parameters, and bounding support. */
export class Parabola {
    /**
     * Evaluates the position, tangent and second derivative of a parabola in its placement frame.
     *
     * The focal distance and parameter both carry length units. If the focal magnitude is
     * at or below the smallest positive normal binary64 number, use the placement X axis
     * as a line to avoid division by a vanishing focal length.
     *
     * @param {object} curve Parabola descriptor.
     * @param {number} parameter Curve parameter in descriptor length units.
     * @returns {{point: number[], tangent: number[], secondDerivative: number[]}} Analytic derivative state.
     */
    static derivatives(curve, parameter) {
        if (Math.abs(curve.focalLength) <= 2 ** -1022) {
            return {
                point: curve.origin.map((component, axis) => component + parameter * curve.xAxis[axis]),
                tangent: curve.xAxis.slice(),
                secondDerivative: [0, 0, 0]
            }
        }
        const abscissa = (parameter * parameter) / (4 * curve.focalLength)
        const tangentScale = parameter / (2 * curve.focalLength)
        const curvatureScale = 1 / (2 * curve.focalLength)
        return {
            point: curve.origin.map((component, axis) => abscissa * curve.xAxis[axis] + parameter * curve.yAxis[axis] + component),
            tangent: curve.xAxis.map((component, axis) => tangentScale * component + curve.yAxis[axis]),
            secondDerivative: curve.xAxis.map((component) => component * curvatureScale)
        }
    }

    /**
     * Evaluates one parabola point.
     *
     * @param {object} curve Parabola descriptor.
     * @param {number} parameter Curve parameter in descriptor length units.
     * @returns {number[]} Point in descriptor length units.
     */
    static point(curve, parameter) {
        return Parabola.derivatives(curve, parameter).point
    }

    /**
     * Recovers the parabola parameter by projecting the vertex displacement onto the local Y axis.
     *
     * @param {object} curve Parabola descriptor.
     * @param {number[]} point Curve point.
     * @returns {number} Signed ordinate parameter in descriptor length units.
     */
    static parameter(curve, point) {
        const delta = point.map((component, axis) => component - curve.origin[axis])
        return delta[0] * curve.yAxis[0] + delta[1] * curve.yAxis[1] + delta[2] * curve.yAxis[2]
    }

    /**
     * Includes the vertex in the bounding points when the trim crosses parameter zero.
     *
     * @param {object} curve Parabola descriptor.
     * @param {number} first First trim parameter.
     * @param {number} last Last trim parameter.
     * @returns {number[][]} Endpoint positions and any interior vertex.
     */
    static boundingPoints(curve, first, last) {
        const parameters = first * last < 0 ? [first, last, 0] : [first, last]
        return parameters.map((parameter) => Parabola.point(curve, parameter))
    }
}
