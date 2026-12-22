import { CircularCurveParameters } from '../../../../brep/curves/circular-point-parameter.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { adjustPeriodicParameterRange } from '../../../../brep/curves/periodic-parameter-range.mjs'

/**
 * Evaluates an analytic curve through analytic curve evaluation's second derivative arithmetic.
 * @param {object} curve Analytic curve.
 * @param {number} parameter Curve parameter.
 * @returns {number[][]|null} Point and two derivatives, or null for unsupported curves.
 */
export function evaluateAnalyticCurveDerivatives(curve, parameter) {
    if (curve?.type !== 'circle' && curve?.type !== 'ellipse') {
        return null
    }
    const cosine = Trigonometry.cos(parameter)
    const sine = Trigonometry.sin(parameter)
    const major = curve.type === 'circle' ? curve.radius : curve.majorRadius
    const minor = curve.type === 'circle' ? curve.radius : curve.minorRadius
    const x = major * cosine
    const y = minor * sine
    const dx = -major * sine
    const dy = minor * cosine
    return [
        curve.origin.map((value, axis) => x * curve.xAxis[axis] + y * curve.yAxis[axis] + value),
        curve.origin.map((unused, axis) => dx * curve.xAxis[axis] + dy * curve.yAxis[axis]),
        curve.origin.map((unused, axis) => -x * curve.xAxis[axis] - y * curve.yAxis[axis])
    ]
}

/**
 * Applies local curve distance search's analytic extrema selection for a circle.
 * Analytic point-to-curve distance extrema enumerates both extrema with linear tolerance, then
 * Interval-based point-to-curve extremum search selects the one whose parameter is closest to the seed.
 * @param {object} curve Analytic curve.
 * @param {number[]} point Query point in working units.
 * @param {number} seed Initial parameter.
 * @param {number[]} domain Allowed increasing parameter range.
 * @returns {{parameter: number, point: number[], distance: number}|null} Selected extremum and squared distance.
 */
export function projectAnalyticCurvePoint(curve, point, seed, domain) {
    if (curve.type === 'circle') {
        const angle = CircularCurveParameters.projectPointAngle(curve, point, 1e-7)
        if (angle === null) {
            return null
        }
        const angleTolerance = 1e-7 / curve.radius
        const period = 2 * Math.PI
        let selected = null
        for (const raw of [angle, angle + Math.PI]) {
            let parameter = adjustPeriodicParameterRange([domain[0], raw], [domain[0], domain[0] + period], angleTolerance)[1]
            if (Math.abs(parameter - period - domain[0]) < angleTolerance) {
                parameter = domain[0]
            }
            if (!(domain[0] - parameter < angleTolerance && parameter - domain[1] < angleTolerance)) {
                continue
            }
            if (selected === null || Math.abs(parameter - seed) <= Math.abs(selected - seed)) {
                selected = parameter
            }
        }
        if (selected === null) {
            return null
        }
        const projected = evaluateAnalyticCurveDerivatives(curve, selected)[0]
        const delta = projected.map((value, index) => value - point[index])
        return { parameter: selected, point: projected, distance: Vector3.dot(delta, delta) }
    }
    return null
}
