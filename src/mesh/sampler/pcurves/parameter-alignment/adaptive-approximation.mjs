import { C1CurveApproximation } from '../c1-curve-approximation.mjs'
import { PcurveBandMatrix } from '../../bspline/projected-pcurves/interpolation-band-matrix.mjs'

/**
 * Applies piecewise polynomial approximation for independent scalar C1 subspaces.
 * Interval bisection visits the left interval first and retains pending right
 * intervals in the same segment budget. Polynomial to control point conversion then
 * interpolates the piecewise power polynomials at Schoenberg stations.
 * @param {number[]} domain Physical source interval.
 * @param {(parameter: number, derivative: number) => number[]} evaluate Composed pcurve evaluator.
 * @param {number[]} tolerances Independent U/V resolutions.
 * @param {number} maximumDegree Polynomial degree limit.
 * @param {number} maximumSegments Interval workspace limit.
 * @param {{onInterval?: (record: object) => void}} [options={}] Optional diagnostic observer.
 * @returns {object|null} B-spline approximation or an invalid/singular interval.
 */
export function approximateSharedParameterCurve(domain, evaluate, tolerances, maximumDegree, maximumSegments, options = {}) {
    if (maximumSegments < 1 || Math.abs(domain[1] - domain[0]) < 1e-9) {
        return null
    }
    const boundaries = domain.slice()
    const intervals = []
    let index = 0
    let wasCut = false
    while (index < boundaries.length - 1) {
        const first = boundaries[index]
        const last = boundaries[index + 1]
        const polynomial = C1CurveApproximation.approximateC1Polynomial(first, last, evaluate, tolerances, maximumDegree, wasCut ? 3 : 0)
        options.onInterval?.({ first, last, ...polynomial })
        if (polynomial.maximumErrors.some((error, axis) => error > tolerances[axis]) &&
            boundaries.length - 1 < maximumSegments && Math.abs(last - first) >= 2e-8) {
            // Interval bisection: lgmin = 10 * parameter tolerance.
            boundaries.splice(index + 1, 0, (first + last) / 2)
            wasCut = true
            continue
        }
        intervals.push(polynomial)
        index += 1
    }
    // Adaptive approximation forces at least degree one before polynomial conversion.
    const degree = Math.max(1, ...intervals.map((interval) => interval.degree))
    const multiplicities = [degree + 1]
    for (let i = 1; i < intervals.length; i += 1) {
        const left = intervals[i - 1]
        const right = intervals[i]
        const leftDerivative = evaluatePowerDerivative(left.powerCoefficients, 1)
        const rightDerivative = evaluatePowerDerivative(right.powerCoefficients, -1)
        const leftSpan = boundaries[i] - boundaries[i - 1]
        const rightSpan = boundaries[i + 1] - boundaries[i]
        // Conversion setup's PRO18577 guard and scalar continuity error test.
        const leftFactor = Math.abs(leftSpan) < 1e-5 ? 0 : 2 / leftSpan
        const rightFactor = Math.abs(rightSpan) < 1e-5 ? 0 : 2 / rightSpan
        let continuous = true
        for (let axis = 0; axis < tolerances.length && continuous; axis += 1) {
            const difference = Math.abs(leftDerivative[axis] * leftFactor - rightDerivative[axis] * rightFactor)
            const mean = Math.abs(leftDerivative[axis] * leftFactor + rightDerivative[axis] * rightFactor)
            if (difference > mean * 1e-9 &&
                (difference * leftSpan > tolerances[axis] * 0.01 || difference * rightSpan > tolerances[axis] * 0.01)) {
                continuous = false
            }
        }
        multiplicities.push(degree - (continuous ? 1 : 0))
    }
    multiplicities.push(degree + 1)
    const knotVector = boundaries.flatMap((value, i) => Array(multiplicities[i]).fill(value))
    const poleCount = knotVector.length - degree - 1
    const parameters = Array.from({ length: poleCount }, (unused, i) => {
        let value = 0
        for (let offset = 1; offset <= degree; offset += 1) {
            value += knotVector[i + offset]
        }
        return value * (1 / degree)
    })
    let intervalIndex = 0
    const points = parameters.map((parameter) => {
        while (parameter >= boundaries[intervalIndex + 1] && intervalIndex < intervals.length - 1) {
            intervalIndex += 1
        }
        let normalized = parameter - boundaries[intervalIndex]
        normalized /= boundaries[intervalIndex + 1] - boundaries[intervalIndex]
        normalized = (1 - normalized) * -1 + normalized
        return evaluatePower(intervals[intervalIndex].powerCoefficients, normalized)
    })
    const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(
        poleCount, degree, knotVector, parameters, Array(poleCount).fill(0), degree, degree
    )
    if (!matrix.length || !PcurveBandMatrix.factorBandMatrix(matrix, degree, degree)) {
        return null
    }
    const coordinates = tolerances.map((unused, axis) =>
        PcurveBandMatrix.solveBandSystem(matrix, degree, degree, points.map((point) => point[axis]))
    )
    return {
        type: 'bspline_curve', degree, knotVector, weights: null, domain: domain.slice(),
        controlPoints: points.map((unused, i) => coordinates.map((axis) => axis[i])),
        knots: boundaries, multiplicities
    }
}

/**
 * Evaluates polynomial value evaluation's ordered Horner loop.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {unknown} Value produced by the current power.
 */
function evaluatePower(coefficients, parameter) {
    const result = coefficients.at(-1).slice()
    for (let i = coefficients.length - 2; i >= 0; i -= 1) {
        for (let axis = 0; axis < result.length; axis += 1) {
            result[axis] = result[axis] * parameter + coefficients[i][axis]
        }
    }
    return result
}

/**
 * Evaluates polynomial evaluation's simultaneous position and tangent Horner recurrence at an interval end.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {unknown} Value produced by the current power derivative.
 */
function evaluatePowerDerivative(coefficients, parameter) {
    const point = coefficients.at(-1).slice()
    const derivative = Array(point.length).fill(0)
    for (let i = coefficients.length - 2; i >= 0; i -= 1) {
        for (let axis = 0; axis < point.length; axis += 1) {
            derivative[axis] = derivative[axis] * parameter + point[axis]
            point[axis] = point[axis] * parameter + coefficients[i][axis]
        }
    }
    return derivative
}
