import { Exponential } from '../numeric/exponential.mjs'
import { evaluateLogarithm } from '../numeric/logarithm.mjs'

/** Evaluates hyperbola points, derivatives, parameters, and bounding support. */
export class Hyperbola {
    /**
     * Evaluates the position, tangent and second derivative using hyperbolic sine and cosine.
     *
     * STEP transfers the positive branch with real semiaxis along placement X and imaginary semiaxis
     * along placement Y. Its parameter is dimensionless and unbounded.
     *
     * @param {object} curve Hyperbola descriptor.
     * @param {number} parameter Dimensionless hyperbolic parameter.
     * @returns {{point: number[], tangent: number[], secondDerivative: number[]}} Analytic derivative state.
     */
    static derivatives(curve, parameter) {
        const cosine = Exponential.cosh(parameter)
        const sine = Exponential.sinh(parameter)
        const secondDerivative = curve.xAxis.map(
            (component, axis) => cosine * curve.majorRadius * component + sine * curve.minorRadius * curve.yAxis[axis]
        )
        return {
            point: secondDerivative.map((component, axis) => component + curve.origin[axis]),
            tangent: curve.xAxis.map(
                (component, axis) => sine * curve.majorRadius * component + cosine * curve.minorRadius * curve.yAxis[axis]
            ),
            secondDerivative
        }
    }

    /**
     * Evaluates one hyperbola point.
     *
     * @param {object} curve Hyperbola descriptor.
     * @param {number} parameter Dimensionless hyperbolic parameter.
     * @returns {number[]} Point in the descriptor's length units.
     */
    static point(curve, parameter) {
        return Hyperbola.derivatives(curve, parameter).point
    }

    /**
     * Recovers the signed parameter by applying inverse hyperbolic sine to the local ordinate divided by the minor radius.
     *
     * @param {object} curve Hyperbola descriptor.
     * @param {number[]} point Point in the descriptor's length units.
     * @returns {number} Dimensionless signed parameter.
     */
    static parameter(curve, point) {
        const delta = point.map((component, axis) => component - curve.origin[axis])
        const ordinate = delta[0] * curve.yAxis[0] + delta[1] * curve.yAxis[1] + delta[2] * curve.yAxis[2]
        return Math.asinh(ordinate / curve.minorRadius)
    }

    /**
     * Collects the endpoints and interior candidates for coordinate bounds of a trimmed hyperbola.
     *
     * @param {object} curve Hyperbola descriptor.
     * @param {number} startParameter First trim parameter.
     * @param {number} endParameter Last trim parameter.
     * @returns {number[][]} Endpoint and coordinate-extremum points.
     */
    static boundingPoints(curve, startParameter, endParameter) {
        const first = Math.min(startParameter, endParameter)
        const last = Math.max(startParameter, endParameter)
        const parameters = [first, last]
        if (first * last < 0) {
            parameters.push(0)
        }
        for (let axis = 0; axis < 3; axis += 1) {
            const ordinate = curve.minorRadius * curve.yAxis[axis]
            const abscissa = curve.majorRadius * curve.xAxis[axis]
            const sum = Math.abs(ordinate + abscissa)
            const difference = Math.abs(abscissa - ordinate)
            if (sum < Number.EPSILON || difference < Number.EPSILON) {
                continue
            }
            const parameter = 0.5 * evaluateLogarithm(difference / sum)
            if (parameter >= first && parameter <= last) {
                parameters.push(parameter)
            }
        }
        return parameters.map((parameter) => Hyperbola.point(curve, parameter))
    }
}
