import { PeriodicBsplineTransfer } from '../domain/surface-periodic-transfer.mjs'
import { BsplineCurve } from './curve-and-descriptors.mjs'

/**
 * Applies B-spline knot and pole conversion and periodic curve conversion.
 * The solver retains only the active unique knots and resizes the pole array. Merely
 * wrapping parameters on the old nonperiodic storage changes endpoint arithmetic.
 * @param {object} curve Original STEP B-spline descriptor.
 * @param {boolean} declaredClosed STEP ClosedCurve logical value.
 * @param {number} [lengthUnitScale=1] Coordinate conversion applied before closure testing.
 * @returns {object} Periodic storage, or the unchanged nonperiodic curve.
 */
export function transferBsplineCurvePeriodicity(curve, declaredClosed, lengthUnitScale = 1) {
    const knots = []
    const multiplicities = []
    for (const value of curve.knotVector) {
        if (value === knots.at(-1)) {
            multiplicities[multiplicities.length - 1] += 1
        } else {
            knots.push(value);
            multiplicities.push(1)
        }
    }
    const total = multiplicities.reduce((sum, value) => sum + value, 0)
    const initiallyPeriodic = total !== curve.controlPoints.length + curve.degree + 1 &&
        multiplicities[0] === multiplicities.at(-1) && total - multiplicities[0] === curve.controlPoints.length
    if (initiallyPeriodic) {
        curve = { ...curve, periodic: true, knotVector: PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, curve.degree), domain: [knots[0], knots.at(-1)] }
    }
    if (curve.periodic || !declaredClosed || curve.degree <= 1) {
        return curve
    }
    // B-spline closure test tests squared endpoint distance against
    // Machine precision after STEP has converted its control points.
    const working =
        lengthUnitScale === 1
            ? curve
            : { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * lengthUnitScale)) }
    const ends = working.domain.map((parameter) => BsplineCurve.evaluateParametricPosition(working, parameter))
    if (ends[0].reduce((sum, value, axis) => sum + (value - ends[1][axis]) ** 2, 0) > Number.EPSILON) {
        return curve
    }
    // Active curve knot limits discard the inactive knot wings.
    let first = 0
    let sum = multiplicities[first]
    while (sum <= curve.degree && first + 1 < knots.length) {
        sum += multiplicities[++first]
    }
    let last = knots.length - 1
    sum = multiplicities[last]
    while (sum <= curve.degree && last > 0) {
        sum += multiplicities[--last]
    }
    const activeKnots = knots.slice(first, last + 1)
    const activeMults = multiplicities.slice(first, last + 1)
    activeMults[0] = activeMults[activeMults.length - 1] = Math.min(curve.degree, Math.max(activeMults[0], activeMults.at(-1)))
    const count = activeMults.slice(0, -1).reduce((sum, value) => sum + value, 0)
    return {
        ...curve,
        periodic: true,
        parameterPeriodic: true,
        periodicDomain: [activeKnots[0], activeKnots.at(-1)],
        knots: activeKnots,
        multiplicities: activeMults,
        controlPoints: curve.controlPoints.slice(0, count),
        weights: curve.weights?.slice(0, count) ?? null,
        knotVector: PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(activeKnots, activeMults, curve.degree),
        domain: [activeKnots[0], activeKnots.at(-1)]
    }
}
