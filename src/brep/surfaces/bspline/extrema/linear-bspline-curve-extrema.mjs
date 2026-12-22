import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'

/**
 * Applies global curve distance search's degree-one B-spline knot-interval search.
 *
 * The solver visits complete knot spans for piecewise linear curves, independently of the C2
 * interval logic used for higher degrees. Its first-span and last-span adjustments are an
 * if/else-if pair, so a single open span retains the natural upper knot after lower extension.
 *
 * @param {object} curve Degree-one B-spline curve.
 * @param {number[]} point Projection point.
 * @param {number[]} bounds Curve-adaptor interval, including any projection extension.
 * @param {number} tolerance Curve parameter resolution.
 * @param {(bounds: number[]) => number[]} findRoots Stationary-distance root finder.
 * @param {(parameter: number) => object|null} evaluateRoot Curve root evaluator.
 * @returns {{parameter: number, point: number[], residual: number, distance: number}|null} Closest minimum.
 */
export function resolveLinearBsplineCurveExtremum(curve, point, bounds, tolerance, findRoots, evaluateRoot) {
    const knots = [...new Set(curve.knotVector)].filter((value) => value >= curve.domain[0] && value <= curve.domain[1])
    if (knots.length < 2) {
        return null
    }
    const [lower, upper] = bounds
    const coincidenceToleranceSquared = 1e-7 * 1e-7
    const knotTolerance = (upper - lower) * 1e-9
    const period = curve.domain[1] - curve.domain[0]
    let periodJump = 0
    if (curve.periodic && period > 0) {
        let periodShift = Math.trunc((lower - knots[0]) / period)
        if (lower < knots[0] - knotTolerance) {
            periodShift -= 1
        }
        periodJump = period * periodShift
    }
    let firstUsedKnot = 0
    let lastUsedKnot = knots.length - 1
    for (let index = 0; index < knots.length && lower >= knots[index] + periodJump - knotTolerance; index += 1) {
        firstUsedKnot = index
    }
    for (let index = knots.length - 1; index >= 0 && upper <= knots[index] + periodJump + knotTolerance; index -= 1) {
        lastUsedKnot = index
    }
    if (firstUsedKnot === lastUsedKnot) {
        firstUsedKnot = 0
        lastUsedKnot = 1
    }

    const minima = []
    let nearestKnot = null
    let previousEndDistance = Infinity
    for (let index = firstUsedKnot; index < lastUsedKnot; index += 1) {
        let first = knots[index] + periodJump
        let last = knots[index + 1] + periodJump
        if (index === firstUsedKnot) {
            first = lower
        } else if (index === lastUsedKnot - 1) {
            last = upper
        }
        const firstPoint = BsplineCurve.evaluateDerivatives(curve, first, 0, { clampParameter: false })[0]
        const lastPoint = BsplineCurve.evaluateDerivatives(curve, last, 0, { clampParameter: false })[0]
        const firstOffset = Vector3.subtract(firstPoint, point)
        const lastOffset = Vector3.subtract(lastPoint, point)
        const reversedChord = Vector3.subtract(firstPoint, lastPoint)
        const firstDerivative = Vector3.dot(reversedChord, firstOffset)
        const lastDerivative = Vector3.dot(reversedChord, lastOffset)
        const firstDistance = index === firstUsedKnot ? GeometryMath.pointDistanceSquared(point, firstPoint) : previousEndDistance
        if (index !== firstUsedKnot && (!nearestKnot || firstDistance < nearestKnot.distance)) {
            nearestKnot = { parameter: first, point: firstPoint, residual: 0, distance: firstDistance }
        }
        previousEndDistance = GeometryMath.pointDistanceSquared(point, lastPoint)
        if (
            !(Math.abs(firstDerivative) < 1e100) ||
            !(Math.abs(lastDerivative) < 1e100) ||
            !(firstDerivative * lastDerivative <= 0 || Math.min(firstDistance, previousEndDistance) < 100 * coincidenceToleranceSquared ||
                2 * Math.min(Math.abs(firstDerivative), Math.abs(lastDerivative)) < 1e-7)
        ) {
            continue
        }
        for (let parameter of findRoots([first, last])) {
            if (curve.periodic && period > 0) {
                while (parameter < lower) {
                    parameter += period
                }
                while (parameter > lower + period) {
                    parameter -= period
                }
            }
            const state = evaluateRoot(parameter)
            if (state?.derivative > 0 && parameter >= lower - tolerance && parameter <= upper + tolerance) {
                minima.push({ parameter, point: state.point, residual: state.residual, distance: GeometryMath.pointDistanceSquared(point, state.point) })
            }
        }
    }
    if (
        nearestKnot &&
        minima.every((entry) => nearestKnot.distance < entry.distance && Math.abs(entry.parameter - nearestKnot.parameter) > tolerance)
    ) {
        minima.push(nearestKnot)
    }
    return minima.reduce((best, entry) => !best || entry.distance < best.distance ? entry : best, null)
}
