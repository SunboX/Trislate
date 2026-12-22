import { EllipseExtrema } from './ellipse-extrema.mjs'
import { Hyperbola } from './hyperbola.mjs'
import { Parabola } from './parabola.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { evaluateLogarithm } from '../numeric/logarithm.mjs'

/**
 * Projects a STEP endpoint onto a parabola or hyperbola by minimizing squared distance.
 *
 * A vertex slightly off the curve can have a different local ordinate from its nearest point.
 * Solve the stationarity equation as a cubic in the parabola parameter or a quartic in the
 * exponential of the hyperbola parameter. If no minimum falls within tolerance, compare the
 * best candidate with the parameter computed directly from the ordinate.
 *
 * @param {object} curve Hyperbola or parabola in working units.
 * @param {number[]} point Endpoint in the same units.
 * @param {number} [precision=1e-7] Distance tolerance in working units.
 * @returns {number} Selected parameter, a length for parabolas and dimensionless for hyperbolas.
 */
export function projectNonperiodicConicParameter(curve, point, precision = 1e-7) {
    const parabola = curve.type === 'parabola'
    const evaluate = parabola ? Parabola.point : Hyperbola.point
    const direct = parabola ? Parabola.parameter : Hyperbola.parameter
    const delta = point.map((value, axis) => value - curve.origin[axis])
    const axial = Vector3.dot(delta, curve.zAxis)
    const projectedDelta = point.map((value, axis) => value + curve.zAxis[axis] * -axial - curve.origin[axis])
    const x = Vector3.dot(projectedDelta, curve.xAxis)
    const y = Vector3.dot(projectedDelta, curve.yAxis)
    let parameters
    if (parabola) {
        const focal = curve.focalLength
        parameters = EllipseExtrema.solveCubicRealRoots(1 / (4 * focal), 0, 2 * focal - x, -2 * focal * y)
    } else {
        const major = curve.majorRadius
        const minor = curve.minorRadius
        const coefficient = (major * major + minor * minor) / 4
        parameters = EllipseExtrema.solveQuarticRealRoots(coefficient, -(x * major + y * minor) / 2, 0, (x * major - y * minor) / 2, -coefficient)
            .filter((root) => root > 0)
            .map((root) => evaluateLogarithm(root))
    }
    const extrema = []
    let closest = null
    let closestSquaredDistance = Number.MAX_VALUE
    for (const parameter of parameters) {
        // Limit the unbounded conic domain to finite parameters before evaluating candidate points.
        if (!(parameter >= -2e100 && parameter <= 2e100)) {
            continue
        }
        const candidate = evaluate(curve, parameter)
        if (extrema.some((other) => squaredDistance(other, candidate) < 1e-14)) {
            continue
        }
        extrema.push(candidate)
        const distance = squaredDistance(candidate, point)
        if (distance < squaredDistance(point, evaluate(curve, parameter + 1)) && distance < closestSquaredDistance) {
            closest = parameter
            closestSquaredDistance = distance
        }
    }
    if (closest !== null && Math.sqrt(closestSquaredDistance) <= precision) {
        return closest
    }
    const fallback = direct(curve, point)
    return closest !== null && closestSquaredDistance < squaredDistance(evaluate(curve, fallback), point) ? closest : fallback
}

/**
 * Measures squared distance between a conic point and a projection target.
 * @param {number[]} a First point in working coordinates.
 * @param {number[]} b Second point in the same frame.
 * @returns {number} Squared Euclidean distance.
 */
function squaredDistance(a, b) {
    const x = a[0] - b[0],
        y = a[1] - b[1],
        z = a[2] - b[2]
    return x * x + y * y + z * z
}
