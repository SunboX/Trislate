import { BsplineKnotInsertion } from '../../../brep/curves/bspline-knot-insertion.mjs'

/**
 * Segments at target multiplicities and reparameterizes the compact knot sequence.
 * @param {object} curve Coordinate B-spline.
 * @param {number[]} limits Projected pcurve trim limits.
 * @param {number[]} domain Target 3D source parameters.
 * @param {number} [matchingDomainTolerance=0] curve range alignment's early-return tolerance.
 * @returns {object} Segmented and reparameterized B-spline.
 */
export function trimMatchingDomainPcurve(curve, limits, domain, matchingDomainTolerance = 0) {
    if (matchingDomainTolerance > 0 && limits.every((value, index) => Math.abs(value - domain[index]) <= matchingDomainTolerance)) {
        return { ...curve, edgeDomain: domain.slice() }
    }
    if (curve.type === 'line') {
        if (Math.abs(limits[1] - limits[0] - domain[1] + domain[0]) <= matchingDomainTolerance) {
            // Curve range alignment translates a line of unchanged parameter length.
            const offset = limits[0] - domain[0]
            return { ...curve, domain: domain.slice(), origin: curve.origin.map((value, axis) => value + offset * curve.direction[axis]) }
        }
        return {
            type: 'bspline_curve',
            degree: 1,
            domain: domain.slice(),
            controlPoints: limits.map((parameter) => curve.origin.map((value, axis) => value + parameter * curve.direction[axis])),
            knotVector: [domain[0], domain[0], domain[1], domain[1]],
            weights: null
        }
    }
    const knots = []
    const mults = []
    for (const knot of curve.knotVector) {
        if (knot === knots.at(-1)) {
            mults[mults.length - 1] += 1
        } else {
            knots.push(knot)
            mults.push(1)
        }
    }
    const tolerance = Math.max(1e-9, BsplineKnotInsertion.knotComparisonEpsilon(Math.max(...limits.map(Math.abs), ...curve.domain.map(Math.abs))))
    const inserted = BsplineKnotInsertion.insertTrimKnots(
        {
            degree: curve.degree,
            knots,
            mults,
            poles: curve.controlPoints,
            weights: curve.weights,
            periodic: false
        },
        limits,
        tolerance
    )
    const lower = inserted.knots.findIndex((knot) => Math.abs(knot - limits[0]) <= tolerance)
    const upper = inserted.knots.findIndex((knot) => Math.abs(knot - limits[1]) <= tolerance)
    const start = inserted.mults.slice(0, lower + 1).reduce((sum, value) => sum + value, 0) - curve.degree - 1
    const end = inserted.mults.slice(0, upper + 1).reduce((sum, value) => sum + value, 0) - curve.degree - 1
    const trimmedKnots = inserted.knots.slice(lower, upper + 1)
    const trimmedMults = inserted.mults.slice(lower, upper + 1)
    trimmedMults[0] = trimmedMults[trimmedMults.length - 1] = curve.degree + 1
    const outputKnots = reparameterizeKnots(trimmedKnots, domain)
    return {
        ...curve,
        domain: domain.slice(),
        controlPoints: inserted.poles.slice(start, end + 1),
        weights: inserted.weights?.slice(start, end + 1) ?? null,
        knotVector: outputKnots.flatMap((knot, index) => Array(trimmedMults[index]).fill(knot))
    }
}

/**
 * Applies knot sequence classification and Reparametrize's accumulated arithmetic.
 * @param {number[]} knots Compact source knot sequence.
 * @param {number[]} domain Increasing requested parameter domain.
 * @returns {number[]} Reparameterized compact knots.
 */
function reparameterizeKnots(knots, domain) {
    let previousStep = Math.abs(Math.abs(knots[1]) - Math.abs(knots[0]))
    let epsilon = BsplineKnotInsertion.knotComparisonEpsilon(knots[0]) + BsplineKnotInsertion.knotComparisonEpsilon(knots[1]) + BsplineKnotInsertion.knotComparisonEpsilon(previousStep)
    let uniform = true
    for (let index = 1; index + 1 < knots.length; index += 1) {
        const step = Math.abs(Math.abs(knots[index + 1]) - Math.abs(knots[index]))
        if (Math.abs(step - previousStep) > epsilon) {
            uniform = false
            break
        }
        previousStep = step
        epsilon = BsplineKnotInsertion.knotComparisonEpsilon(knots[index]) + BsplineKnotInsertion.knotComparisonEpsilon(knots[index + 1]) + BsplineKnotInsertion.knotComparisonEpsilon(step)
    }
    const output = [domain[0]]
    const length = domain[1] - domain[0]
    for (let index = 1; index < knots.length; index += 1) {
        const step = uniform ? length / (knots.length - 1) : length * ((knots[index] - knots[index - 1]) / (knots.at(-1) - knots[0]))
        let next = output[index - 1] + step
        const knotEpsilon = BsplineKnotInsertion.knotComparisonEpsilon(output[index - 1])
        if (!uniform && next - output[index - 1] <= knotEpsilon) {
            next = nextTowardPositive(output[index - 1] + knotEpsilon)
        }
        output.push(next)
    }
    return output
}

/**
 * Returns the next representable number toward positive infinity, including for negative knots.
 * @param {number} value Input value to evaluate or validate.
 * @returns {number} Value.
 */
function nextTowardPositive(value) {
    if (value === 0) {
        return Number.MIN_VALUE
    }
    const storage = new DataView(new ArrayBuffer(8))
    storage.setFloat64(0, value)
    storage.setBigUint64(0, storage.getBigUint64(0) + (value > 0 ? 1n : -1n))
    return storage.getFloat64(0)
}
