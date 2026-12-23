import { bsplineC1Intervals } from '../../../src/brep/intersections/curve-polygons.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Reference construction with one Set, one spread and one filtered copy per distinct knot.
 * @param {object} curve Untrimmed curve adaptor.
 * @param {number[]} range Requested intersection domain.
 * @returns {number[][]} Full adaptor C1 intervals.
 */
function referenceC1Intervals(curve, range) {
    if (
        curve?.type !== 'bspline_curve' ||
        !Array.isArray(curve.knotVector) ||
        !Array.isArray(curve.domain) ||
        !Number.isInteger(curve.degree)
    ) {
        return [range]
    }
    const unique = [...new Set(curve.knotVector)]
    const boundaries = [
        curve.domain[0],
        ...unique.filter(
            (knot) =>
                knot > curve.domain[0] &&
                knot < curve.domain[1] &&
                curve.knotVector.filter((value) => value === knot).length >= curve.degree
        ),
        curve.domain[1]
    ]
    return boundaries.slice(1).map((end, index) => [boundaries[index], end])
}

/**
 * Serializes nested numbers by their bits so -0, NaN and holes cannot compare equal to other values.
 * @param {unknown} value Interval list or nested value.
 * @returns {string} Canonical text.
 */
function exactText(value) {
    if (Array.isArray(value)) {
        const parts = []
        for (let index = 0; index < value.length; index += 1) {
            parts.push(index in value ? exactText(value[index]) : 'hole')
        }
        return `[${parts.join(',')}]`
    }
    if (typeof value === 'number') {
        return `f64:${new BigUint64Array(new Float64Array([value]).buffer)[0].toString(16)}`
    }
    return String(value)
}

/**
 * Creates a deterministic generator of doubles in [0, 1).
 * @param {number} seed Unsigned 32-bit start state.
 * @returns {() => number} Mulberry32 generator.
 */
function createRandom(seed) {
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
 * Compares the allocation-free construction with the reference for one curve.
 * @param {object|null|undefined} curve Curve adaptor under test.
 * @param {number[]} [range=[0.25, 0.75]] Requested intersection domain.
 * @returns {number[][]} Intervals returned by the production function.
 */
function assertMatchesReference(curve, range = [0.25, 0.75]) {
    const actual = bsplineC1Intervals(curve, range)
    assert.equal(exactText(actual), exactText(referenceC1Intervals(curve, range)))
    return actual
}

/**
 * Builds a spline descriptor carrying only the fields the interval construction reads.
 * @param {unknown[]} knotVector Flat knot vector.
 * @param {number} degree Spline degree.
 * @param {unknown[]} [domain] Adaptor domain; defaults to the first and last knot.
 * @returns {object} Curve adaptor.
 */
function spline(knotVector, degree, domain = [knotVector[0], knotVector.at(-1)]) {
    return { type: 'bspline_curve', knotVector, degree, domain }
}

test('interior knots split the domain only when their multiplicity reaches the degree', () => {
    const curve = spline([0, 0, 0, 0, 1, 2, 2, 3, 3, 3, 4, 4, 4, 4], 3)
    assert.deepEqual(assertMatchesReference(curve), [
        [0, 3],
        [3, 4]
    ])
    assert.deepEqual(assertMatchesReference({ ...curve, degree: 2 }), [
        [0, 2],
        [2, 3],
        [3, 4]
    ])
    assert.deepEqual(assertMatchesReference({ ...curve, degree: 1 }), [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 4]
    ])
    // The adaptor domain, not the outer knots, decides which knots are interior.
    assert.deepEqual(assertMatchesReference({ ...curve, degree: 1, domain: [1, 3] }), [
        [1, 2],
        [2, 3]
    ])
})

test('curves without usable spline metadata return the requested range itself', () => {
    const range = [0.25, 0.75]
    for (const curve of [
        null,
        undefined,
        { type: 'line' },
        { type: 'bspline_curve', knotVector: new Float64Array([0, 0, 1, 1]), degree: 1, domain: [0, 1] },
        { type: 'bspline_curve', knotVector: [0, 0, 1, 1], degree: 1 },
        { type: 'bspline_curve', knotVector: [0, 0, 1, 1], degree: 1.5, domain: [0, 1] },
        { type: 'bspline_curve', knotVector: [0, 0, 1, 1], degree: NaN, domain: [0, 1] }
    ]) {
        const intervals = bsplineC1Intervals(curve, range)
        assert.equal(intervals.length, 1)
        assert.equal(intervals[0], range)
        assertMatchesReference(curve, range)
    }
})

test('signed zeros, non-finite values, holes and unsorted vectors match the reference', () => {
    const holey = [0, 0, 1, 1, 2, 2]
    delete holey[3]
    const cases = [
        spline([], 1, [0, 1]),
        spline([5], 0, [0, 10]),
        spline([5], 1, [0, 10]),
        spline([-1, -1, -0, 0, 1, 1], 1),
        spline([-1, -1, -0, 0, 1, 1], 2),
        spline([-1, -1, 0, -0, 1, 1], 2),
        spline([-1, -0, 1], 1),
        spline([-1, 0, 1], 0),
        spline([-1, 0.5, 1], -3),
        spline([1, 0, 1, -0, 0.5, 0.5, 2, 0.5], 2, [-1, 3]),
        spline([3, 2, 2, 1, 1, 1, 0], 2, [0, 3]),
        spline([0, NaN, 0.5, 0.5, NaN, 1], 2, [0, 1]),
        spline([NaN, NaN], 1, [0, 1]),
        spline([0, 0.5, 0.5, 1], 2, [NaN, 1]),
        spline([0, 0.5, 0.5, 1], 2, [0, NaN]),
        spline([0, 0.5, 0.5, 1], 2, [1, 0]),
        spline([-Infinity, 0, 0, Infinity], 2, [-Infinity, Infinity]),
        spline([-Infinity, -Infinity, 0, Infinity, Infinity], 1, [-Infinity, Infinity]),
        spline([0, '0.5', 0.5, 1], 1, [0, 1]),
        spline([0, undefined, 0.5, null, 1], 1, [0, 1]),
        spline(holey, 1, [0, 2]),
        spline([0, 0, 1, 1], 1, [undefined, undefined])
    ]
    for (const curve of cases) {
        assertMatchesReference(curve)
    }
    // A negative zero knot is reported as positive zero in both the sorted and the unsorted path.
    assert.ok(Object.is(bsplineC1Intervals(spline([-1, -0, 1], 1), [0, 1])[0][1], 0))
    assert.ok(Object.is(bsplineC1Intervals(spline([1, -0, -1], 1, [-1, 1]), [0, 1])[0][1], 0))
})

test('random knot vectors match the reference in sorted and shuffled order', () => {
    const random = createRandom(0x2c1b3c6d)
    let split = 0
    for (let round = 0; round < 3000; round += 1) {
        const degree = Math.floor(random() * 5)
        const knots = []
        const distinct = 1 + Math.floor(random() * 7)
        for (let index = 0; index < distinct; index += 1) {
            // A small value grid produces repeated knots, signed zeros and equal neighbours.
            const value = (Math.floor(random() * 9) - 4) / 2
            const multiplicity = 1 + Math.floor(random() * 4)
            for (let copy = 0; copy < multiplicity; copy += 1) {
                knots.push(value === 0 && random() < 0.5 ? -0 : value)
            }
        }
        if (round % 2 === 0) {
            knots.sort((first, second) => first - second)
        }
        const domain = round % 5 === 0 ? [-1.25, 1.75] : [Math.min(...knots), Math.max(...knots)]
        const intervals = assertMatchesReference(spline(knots, degree, domain))
        split += intervals.length > 1 ? 1 : 0
        // Results are fresh: editing one must not leak into a repeated query.
        intervals[0][0] = 99
        assertMatchesReference(spline(knots, degree, domain))
    }
    assert.ok(split > 300)
})
