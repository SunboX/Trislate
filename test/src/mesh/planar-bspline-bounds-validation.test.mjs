import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import { resolvePlanarBsplineBounds } from '../../../src/brep/planar/geometry/bspline-bounds.mjs'

/**
 * Former validation prologue of resolvePlanarBsplineBounds, kept verbatim as the reference.
 * @param {object} curve B-spline descriptor with an expanded knot vector.
 * @param {number} first First requested parameter.
 * @param {number} last Last requested parameter.
 * @param {number} tolerance Bounding-box enlargement.
 * @returns {boolean} Whether the former implementation accepted the input.
 */
function formerlyAccepted(curve, first, last, tolerance) {
    if (
        curve?.type !== 'bspline_curve' ||
        !Number.isInteger(curve.degree) ||
        curve.degree < 1 ||
        curve.degree > 25 ||
        ![first, last, tolerance].every(Number.isFinite) ||
        last < first ||
        !Array.isArray(curve.knotVector) ||
        !Array.isArray(curve.controlPoints) ||
        curve.controlPoints.length < 2
    ) {
        return false
    }
    const knots = []
    const mults = []
    for (const value of curve.knotVector) {
        if (!Number.isFinite(value) || value < knots.at(-1)) {
            return false
        }
        if (value === knots.at(-1)) {
            mults[mults.length - 1] += 1
        } else {
            knots.push(value)
            mults.push(1)
        }
    }
    const periodic = curve.periodic === true
    const count = mults.reduce((sum, value) => sum + value, 0) - (periodic ? mults[0] : curve.degree + 1)
    return !(
        knots.length < 2 ||
        count !== curve.controlPoints.length ||
        (periodic && mults[0] !== mults.at(-1)) ||
        mults.some((value, index) => value > curve.degree + (!periodic && (index === 0 || index === mults.length - 1) ? 1 : 0)) ||
        knots.some((value, index) => index > 0 && value - knots[index - 1] <= BsplineKnotInsertion.knotComparisonEpsilon(knots[index - 1])) ||
        curve.controlPoints.some(
            (point) => point.length < 2 || !((!(0 in point) || Number.isFinite(point[0])) && (!(1 in point) || Number.isFinite(point[1])))
        ) ||
        (curve.weights &&
            (curve.weights.length !== count ||
                curve.weights.some((weight) => !Number.isFinite(weight) || weight <= 2.2250738585072014e-308)))
    )
}

/**
 * Creates a deterministic pseudo-random generator.
 * @param {number} seed Unsigned 32-bit seed.
 * @returns {() => number} Generator of numbers in [0, 1).
 */
function mulberry32(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let value = state
        value = Math.imul(value ^ (value >>> 15), value | 1)
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * Builds a random descriptor near the validity boundaries: multiplicities around the degree,
 * knot gaps down to one ulp, special numbers, holes and pole or weight count mismatches.
 * @param {() => number} random Generator of numbers in [0, 1).
 * @returns {{curve: object, first: number, last: number, tolerance: number}} Bounds query.
 */
function randomQuery(random) {
    const pick = (values) => values[Math.floor(random() * values.length)]
    // Rare choices: invalid degrees, special starting knots and degenerate gaps or multiplicities.
    const rare = () => random() < 0.08
    const degree = rare() ? pick([25, 26, 0, 2.5]) : pick([1, 2, 3, 5])
    const integerDegree = Number.isInteger(degree) ? degree : 2
    const periodic = random() < 0.3
    const distinct = rare() ? pick([0, 1]) : pick([2, 3, 4, 7])
    const knotVector = []
    let knot = rare() ? pick([-0, 1e300, -Number.MAX_VALUE]) : pick([0, -3, 0.125])
    for (let index = 0; index < distinct; index += 1) {
        const end = index === 0 || index === distinct - 1
        const regular = periodic ? 1 : end ? integerDegree + 1 : 1 + Math.floor(random() * integerDegree)
        const multiplicity = rare() ? Math.max(1, regular + pick([-1, 1, 2])) : regular
        for (let repeat = 0; repeat < multiplicity; repeat += 1) {
            knotVector.push(knot)
        }
        knot += rare() ? pick([Number.EPSILON, 5e-324, 0, -1, Math.abs(knot) * Number.EPSILON]) : pick([1, 0.25, 3])
    }
    if (rare() && knotVector.length > 0) {
        knotVector[Math.floor(random() * knotVector.length)] = pick([NaN, Infinity, -Infinity, undefined, null, '1'])
    }
    const expected = Math.max(0, knotVector.length - (periodic ? (distinct > 0 ? 1 : 0) : integerDegree + 1))
    const poleCount = rare() ? Math.max(0, expected + pick([-1, 1, 2])) : expected
    const controlPoints = Array.from({ length: poleCount }, () => [random() * 4 - 2, random() * 4 - 2, 0])
    if (rare() && poleCount > 0) {
        controlPoints[Math.floor(random() * poleCount)] = pick([[NaN, 0, 0], [0], [1, Infinity, 0], [0, 0]])
    }
    if (rare() && poleCount > 2) {
        delete controlPoints[1]
    }
    let weights = null
    if (random() < 0.6) {
        weights = Array.from({ length: rare() ? poleCount + 1 : poleCount }, () => 0.5 + random())
        if (rare() && weights.length > 0) {
            weights[Math.floor(random() * weights.length)] = pick([0, -1, NaN, Infinity, 2.2250738585072014e-308])
        }
        if (rare() && weights.length > 1) {
            delete weights[0]
        }
    }
    const lower = knotVector[0] ?? 0
    const upper = knotVector.at(-1) ?? 1
    const first = rare() ? pick([NaN, Infinity, -1]) : pick([lower, lower, 0.5])
    const last = rare() ? pick([NaN, -2, first]) : pick([upper, upper, first + 0.5])
    const tolerance = rare() ? pick([0, -1e-7, NaN]) : 1e-7
    return { curve: { type: 'bspline_curve', degree, periodic, knotVector, controlPoints, weights }, first, last, tolerance }
}

/**
 * Computes the full-interval control hull that an accepted descriptor yields, or undefined when the
 * query does not request exactly the full domain of a hole-free pole array.
 * @param {object} curve Descriptor accepted by the former validation.
 * @param {number} first First requested parameter.
 * @param {number} last Last requested parameter.
 * @param {number} tolerance Bounding-box enlargement.
 * @returns {{min: number[], max: number[]}|undefined} Expected bounds of the untrimmed control hull.
 */
function expectedFullHull(curve, first, last, tolerance) {
    const knots = [...new Set(curve.knotVector)]
    const count = curve.controlPoints.length
    const domain = curve.periodic ? [knots[0], knots.at(-1)] : [curve.knotVector[curve.degree], curve.knotVector[count]]
    if (first === last || first !== domain[0] || last !== domain[1] || Object.keys(curve.controlPoints).length !== count) {
        return undefined
    }
    const min = [Infinity, Infinity]
    const max = [-Infinity, -Infinity]
    for (const point of curve.controlPoints) {
        for (let axis = 0; axis < 2; axis += 1) {
            min[axis] = Math.min(min[axis], point[axis])
            max[axis] = Math.max(max[axis], point[axis])
        }
    }
    const gap = Math.abs(tolerance)
    return { min: min.map((value) => value - gap), max: max.map((value) => value + gap) }
}

test('planar B-spline bounds accept exactly the inputs the former compact-knot validation accepted', () => {
    const random = mulberry32(0x5eed)
    let hulls = 0
    let rejected = 0
    for (let round = 0; round < 6000; round += 1) {
        const { curve, first, last, tolerance } = randomQuery(random)
        const label = JSON.stringify({ curve, first, last, tolerance })
        if (!formerlyAccepted(curve, first, last, tolerance)) {
            assert.equal(resolvePlanarBsplineBounds(curve, first, last, tolerance), null, label)
            rejected += 1
            continue
        }
        // An accepted full-interval query must reach the control hull; a wrongly rejected one would return null.
        const expected = expectedFullHull(curve, first, last, tolerance)
        if (expected !== undefined) {
            assert.deepEqual(resolvePlanarBsplineBounds(curve, first, last, tolerance), expected, label)
            hulls += 1
        }
    }
    assert.ok(rejected > 3000, `rejected ${rejected}`)
    assert.ok(hulls > 600, `hulls ${hulls}`)
})

test('planar B-spline bounds of the full interval are the control hull enlarged by the tolerance', () => {
    const curve = {
        type: 'bspline_curve',
        degree: 2,
        knotVector: [0, 0, 0, 0.5, 1, 1, 1],
        controlPoints: [
            [0, 0, 0],
            [1, 3, 0],
            [2, -1, 0],
            [4, 0.5, 0]
        ],
        weights: null
    }
    assert.deepEqual(resolvePlanarBsplineBounds(curve, 0, 1, 0.25), { min: [-0.25, -1.25], max: [4.25, 3.25] })
    // Periodic descriptors read their domain from the first and last distinct knots.
    const periodic = { ...curve, periodic: true, knotVector: [0, 1, 2, 3, 4], controlPoints: curve.controlPoints }
    assert.deepEqual(resolvePlanarBsplineBounds(periodic, 0, 4, 0), { min: [0, -1], max: [4, 3] })
    // Excess interior multiplicity, a decreasing knot and a one-ulp knot gap are rejected.
    assert.equal(resolvePlanarBsplineBounds({ ...curve, knotVector: [0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1] }, 0, 1), null)
    assert.equal(resolvePlanarBsplineBounds({ ...curve, knotVector: [0, 0, 0, 0.5, 0.25, 1, 1] }, 0, 1), null)
    const gap = 0.5 + Number.EPSILON / 2
    assert.equal(
        resolvePlanarBsplineBounds(
            { ...curve, knotVector: [0, 0, 0, 0.5, gap, 1, 1, 1], controlPoints: [...curve.controlPoints, [5, 5, 0]] },
            0,
            1
        ),
        null
    )
})
