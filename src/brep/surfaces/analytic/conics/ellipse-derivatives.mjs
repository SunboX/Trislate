import { Trigonometry } from '../numeric/trigonometry.mjs'

// Copy both trigonometric values into locals before the next evaluation reuses this buffer.
const trigonometry = new Float64Array(2)

/**
 * Evaluates the ellipse position and its first three derivatives with respect to the angle.
 *
 * Scale the sine and cosine by the radii before multiplying by the axis components.
 * Add the origin to the position and positive zero to each derivative component.
 * This final addition maps negative zero to positive zero.
 *
 * @param {{origin: number[], xAxis: number[], yAxis: number[], majorRadius?: number, minorRadius?: number, radius?: number}} curve Ellipse descriptor, or a circle with a single radius.
 * @param {number} parameter Angular parameter.
 * @returns {number[][]} New point and derivatives one through three, each with three components.
 */
export function evaluateEllipseDerivatives(curve, parameter) {
    Trigonometry.sinCosInto(parameter, trigonometry, 0)
    const sine = trigonometry[0]
    const cosine = trigonometry[1]
    const major = curve.majorRadius ?? curve.radius
    const minor = curve.minorRadius ?? curve.radius
    const { xAxis, yAxis } = curve
    return [
        combineEllipsePoint(xAxis, cosine * major, yAxis, sine * minor, curve.origin),
        combineEllipseDerivative(xAxis, -sine * major, yAxis, cosine * minor),
        combineEllipseDerivative(xAxis, -cosine * major, yAxis, -sine * minor),
        combineEllipseDerivative(xAxis, sine * major, yAxis, -cosine * minor)
    ]
}

/**
 * Evaluates the ellipse position with the same rounding as the joint derivative calculation.
 * @param {{origin: number[], xAxis: number[], yAxis: number[], majorRadius?: number, minorRadius?: number, radius?: number}} curve Ellipse descriptor, or a circle with a single radius.
 * @param {number} parameter Angular parameter.
 * @returns {number[]} New three-component point.
 */
export function evaluateEllipsePosition(curve, parameter) {
    Trigonometry.sinCosInto(parameter, trigonometry, 0)
    const sine = trigonometry[0]
    const cosine = trigonometry[1]
    const major = curve.majorRadius ?? curve.radius
    const minor = curve.minorRadius ?? curve.radius
    return combineEllipsePoint(curve.xAxis, cosine * major, curve.yAxis, sine * minor, curve.origin)
}

/**
 * Combines the two scaled axis directions before adding the ellipse center.
 * @param {number[]} xAxis Ellipse major-axis direction.
 * @param {number} x Coefficient of the major axis.
 * @param {number[]} yAxis Ellipse minor-axis direction.
 * @param {number} y Coefficient of the minor axis.
 * @param {number[]} origin Ellipse center.
 * @returns {number[]} New three-component point.
 */
function combineEllipsePoint(xAxis, x, yAxis, y, origin) {
    return [x * xAxis[0] + y * yAxis[0] + origin[0], x * xAxis[1] + y * yAxis[1] + origin[1], x * xAxis[2] + y * yAxis[2] + origin[2]]
}

/**
 * Expresses a derivative in the ellipse frame without translating it by the center.
 * The trailing `+0` is retained because it maps a negative-zero component to positive zero.
 * @param {number[]} xAxis Ellipse major-axis direction.
 * @param {number} x Coefficient of the major axis.
 * @param {number[]} yAxis Ellipse minor-axis direction.
 * @param {number} y Coefficient of the minor axis.
 * @returns {number[]} New three-component derivative vector.
 */
function combineEllipseDerivative(xAxis, x, yAxis, y) {
    return [x * xAxis[0] + y * yAxis[0] + 0, x * xAxis[1] + y * yAxis[1] + 0, x * xAxis[2] + y * yAxis[2] + 0]
}
