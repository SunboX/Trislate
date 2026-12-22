import { PeriodicBsplineTransfer } from '../surfaces/bspline/domain/surface-periodic-transfer.mjs'

/**
 * Reverses the knots, multiplicities, control points and weights of a B-spline copy.
 * Periodic control points are reversed on each side of the index derived from its flat knots.
 * @param {object} curve Supporting B-spline in transferred orientation.
 * @returns {object} Reversed control-net and knot arrays for the resulting curve.
 */
export function reverseBsplineCurve(curve) {
    const { degree, knotVector: flatKnots } = curve
    const periodic = curve.periodic === true
    const first = flatKnots[degree]
    const last = flatKnots[flatKnots.length - degree - 1]
    const knots = []
    const multiplicities = []
    for (const value of flatKnots) {
        if (periodic && (value < first || value > last)) {
            continue
        }
        if (value === knots.at(-1)) {
            multiplicities[multiplicities.length - 1] += 1
        } else {
            knots.push(value)
            multiplicities.push(1)
        }
    }
    reverseKnots(knots)
    multiplicities.reverse()
    const knotVector = periodic
        ? PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(knots, multiplicities, degree)
        : knots.flatMap((value, index) => Array(multiplicities[index]).fill(value))
    const firstSegmentLength = periodic ? (flatKnots.length - degree - 2) % curve.controlPoints.length + 1 : curve.controlPoints.length
    /**
     * Reverse each side of the periodic seam separately so the seam stays at the same parameter.
     * @template T
     * @param {T[]} values Control points or matching rational weights in forward order.
     * @returns {T[]} Reordered copy with the same seam index.
     */
    const reverseControls = (values) => values.slice(0, firstSegmentLength).reverse().concat(values.slice(firstSegmentLength).reverse())
    return {
        ...curve,
        controlPoints: reverseControls(curve.controlPoints),
        weights: curve.weights ? reverseControls(curve.weights) : null,
        knotVector,
        ...(curve.knots ? { knots, multiplicities } : {}),
        domain: [knotVector[degree], knotVector[knotVector.length - degree - 1]]
    }
}

/**
 * Reflects interior knots by accumulating the opposite span widths from each end.
 * @param {number[]} knots Distinct knots in ascending order, updated in place.
 * @returns {void}
 */
function reverseKnots(knots) {
    let first = 1,
        last = knots.length - 2
    let firstKnot = knots[0],
        lastKnot = knots.at(-1)
    let firstValue = firstKnot,
        lastValue = lastKnot
    while (first <= last) {
        firstValue += lastKnot - knots[last]
        lastValue -= knots[first] - firstKnot
        firstKnot = knots[first]
        lastKnot = knots[last]
        knots[first++] = firstValue
        knots[last--] = lastValue
    }
}
