import test from 'node:test'
import assert from 'node:assert/strict'

import { BsplineAdaptorBoundary } from '../../../src/brep/surfaces/bspline/adaptors/adaptor-boundary-state.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'

/**
 * Applies knot interval search on a freshly built compact knot list.
 * @param {number[]} knots Compact knots.
 * @param {number} parameter Located parameter.
 * @returns {number} Zero-based knot index, -1 before the first knot or the length past the last.
 */
function referenceHunt(knots, parameter) {
    if (knots[0] > parameter) {
        return -1
    }
    if (knots.at(-1) < parameter) {
        return knots.length
    }
    let low = 0
    let high = knots.length - 1
    while (high - low > 1) {
        const middle = Math.floor((high + low) / 2)
        if (knots[middle] < parameter) {
            low = middle
        } else {
            high = middle
        }
    }
    return low
}

/**
 * Reference boundary state that allocates its compact knots and multiplicities on every call.
 * @param {object} curve B-spline descriptor with `knotVector`, `degree` and optional compact arrays.
 * @param {number} parameter Evaluated parameter.
 * @param {number[]|undefined} bounds Adaptor trim bounds.
 * @param {number} [boundaryParameter=parameter] Original trim parameter.
 * @returns {{span: number|null, parameter: number}|null} Boundary state, or null away from a trim bound.
 */
function referenceBoundaryState(curve, parameter, bounds, boundaryParameter = parameter) {
    if (!Array.isArray(bounds) || !bounds.includes(boundaryParameter)) {
        return null
    }
    const flat = curve.knotVector
    let spanParameter = boundaryParameter
    if (curve.periodic === true && Number.isFinite(spanParameter)) {
        const first = flat[curve.degree]
        const last = flat[flat.length - curve.degree - 1]
        const period = last - first
        if (period > 0) {
            while (spanParameter > last) {
                spanParameter -= period
            }
            while (spanParameter < first) {
                spanParameter += period
            }
        }
    }
    const normalized = BsplineAdaptorBoundary.normalizeBsplineCurveLocalParameter(curve, boundaryParameter)
    /**
     * Applies the supplied-index validity gate of spline evaluation setup.
     * @param {number} span Candidate flat span.
     * @returns {{span: number|null, parameter: number}} Boundary state.
     */
    const prepare = (span) => {
        if (span < curve.degree || span >= flat.length - curve.degree) {
            span = BsplineSurfacePolynomial.locateCacheSpan(flat, curve.degree, normalized)
        }
        return { span, parameter: normalized }
    }
    const tolerance = 5e-10
    const firstKnot = curve.knots?.[0] ?? (curve.periodic === true ? flat[curve.degree] : flat[0])
    const lastKnot = curve.knots?.at(-1) ?? (curve.periodic === true ? flat[flat.length - curve.degree - 1] : flat.at(-1))
    if (Math.abs(spanParameter - firstKnot) <= tolerance) {
        return prepare(boundaryParameter === bounds[0] ? flat.lastIndexOf(firstKnot) : -1)
    }
    if (Math.abs(spanParameter - lastKnot) <= tolerance) {
        return prepare(boundaryParameter === bounds[0] ? flat.lastIndexOf(lastKnot) : flat.indexOf(lastKnot) - 1)
    }
    let knots = curve.knots
    let multiplicities = curve.multiplicities
    if (!Array.isArray(knots) || !Array.isArray(multiplicities)) {
        knots = []
        multiplicities = []
        const periodic = Boolean(curve.periodic)
        const first = periodic ? flat[curve.degree] : flat[0]
        const last = periodic ? flat[flat.length - curve.degree - 1] : flat[flat.length - 1]
        for (const knot of flat) {
            if (knot < first || knot > last) {
                continue
            }
            if (knots.at(-1) === knot) {
                multiplicities[multiplicities.length - 1]++
            } else {
                knots.push(knot)
                multiplicities.push(1)
            }
        }
    }
    let from
    let to
    if (Math.abs(spanParameter - knots[0]) <= tolerance) {
        from = to = 1
    } else if (Math.abs(spanParameter - knots.at(-1)) <= tolerance) {
        from = to = knots.length
    } else if (spanParameter < knots[0]) {
        from = 0
        to = 1
    } else if (spanParameter > knots.at(-1)) {
        from = knots.length
        to = from + 1
    } else {
        let index = Math.max(0, Math.min(knots.length - 1, referenceHunt(knots, spanParameter)))
        while (index + 1 < knots.length && Math.abs(knots[index + 1] - spanParameter) <= tolerance) {
            index++
        }
        from = index + 1
        to = Math.abs(knots[index] - spanParameter) <= tolerance ? from : from + 1
    }
    if (boundaryParameter === bounds[0]) {
        if (from < 1) {
            from = 1
        }
        if (from >= to) {
            to = from + 1
        }
    } else {
        if (to > knots.length) {
            to = knots.length
        }
        if (from >= to) {
            from = to - 1
        }
    }
    const index = from - 1
    let flatIndex = index + 1
    for (let i = 1; i < index + 1; i++) {
        flatIndex += multiplicities[i] - 1
    }
    flatIndex += curve.periodic === true ? curve.degree : multiplicities[0] - 1
    return prepare(flatIndex - 1)
}

/**
 * Builds a flat-only descriptor from compact knots and multiplicities.
 * @param {number} degree Curve degree.
 * @param {number[]} knots Compact knots.
 * @param {number[]} multiplicities Multiplicity of each compact knot.
 * @param {object} [extra={}] Additional descriptor fields.
 * @returns {object} Descriptor with the expanded `knotVector` only.
 */
function flatCurve(degree, knots, multiplicities, extra = {}) {
    const knotVector = []
    for (let index = 0; index < knots.length; index += 1) {
        for (let repeat = 0; repeat < multiplicities[index]; repeat += 1) {
            knotVector.push(knots[index])
        }
    }
    return { type: 'bspline_curve', degree, knotVector, ...extra }
}

/**
 * Asserts two boundary states are the same value, including NaN and signed zero.
 * @param {{span: number|null, parameter: number}|null} actual State from the importer.
 * @param {{span: number|null, parameter: number}|null} expected State from the reference.
 * @param {string} label Case description for the failure message.
 * @returns {void}
 */
function assertSameState(actual, expected, label) {
    if (expected === null) {
        assert.equal(actual, null, label)
        return
    }
    assert.ok(actual, label)
    assert.ok(Object.is(actual.span, expected.span), `${label}: span ${actual.span} !== ${expected.span}`)
    assert.ok(Object.is(actual.parameter, expected.parameter), `${label}: parameter ${actual.parameter} !== ${expected.parameter}`)
}

/**
 * Queries the curves one after another, so each one meets the compact-knot storage left by its predecessor,
 * and compares every boundary state with the allocating reference. Each curve is queried at its flat knots,
 * at their neighbours inside and outside the position tolerance window and at the extra parameters, with the parameter
 * as lower, upper and degenerate trim bound.
 * @param {object[]} curves Descriptors in query order.
 * @param {number[]} extraParameters Parameters added to the knot-derived candidates of every curve.
 * @returns {number} Number of compared boundary states.
 */
function compareSequenceWithReference(curves, extraParameters) {
    let compared = 0
    for (const [curveIndex, curve] of curves.entries()) {
        const candidates = new Set(extraParameters)
        for (const knot of curve.knotVector) {
            candidates.add(knot)
            candidates.add(knot + 2e-10)
            candidates.add(knot - 2e-10)
            candidates.add(knot + 0.05)
        }
        for (const parameter of candidates) {
            for (const bounds of [
                [parameter, 50],
                [-50, parameter],
                [parameter, parameter]
            ]) {
                assertSameState(
                    BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, parameter, bounds),
                    referenceBoundaryState(curve, parameter, bounds),
                    `curve ${curveIndex}, parameter ${parameter}, bounds ${bounds}`
                )
                compared += 1
            }
        }
    }
    return compared
}

/**
 * Creates a deterministic pseudo-random source, a 32-bit linear congruential generator.
 * @param {number} seed Initial 32-bit state.
 * @returns {() => number} Function returning the next uniform value in [0, 1).
 */
function seededRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

/**
 * Builds a flat-only descriptor with a random degree, knot count, spacing and multiplicities.
 * End multiplicities are not forced to degree + 1, so clamped and unclamped vectors both occur.
 * @param {() => number} random Uniform source in [0, 1).
 * @returns {object} Periodic or non-periodic descriptor with one to nine compact knots on a 0.25 grid.
 */
function randomFlatCurve(random) {
    const degree = Math.floor(random() * 4)
    const knotCount = 1 + Math.floor(random() * 9)
    const knots = []
    const multiplicities = []
    let knot = Math.floor(random() * 9) * 0.5 - 2
    for (let index = 0; index < knotCount; index += 1) {
        knots.push(knot)
        multiplicities.push(1 + Math.floor(random() * (degree + 1)))
        knot += 0.25 * (1 + Math.floor(random() * 4))
    }
    return flatCurve(degree, knots, multiplicities, random() < 0.35 ? { periodic: true } : {})
}

test('boundary states on reused compact-knot storage match freshly built compact knots', () => {
    const long = flatCurve(3, [0, 0.1, 0.25, 0.4, 0.4 + 2e-10, 0.6, 0.75, 0.9, 1.5, 2], [4, 1, 2, 3, 1, 1, 2, 1, 3, 4])
    const short = flatCurve(2, [1, 2], [3, 3])
    const middle = flatCurve(2, [-1, 0, 0.5, 3], [3, 2, 1, 3])
    const periodic = flatCurve(2, [-0.5, 0, 0.5, 1, 1.5, 2, 2.5], [1, 1, 1, 1, 1, 1, 1], { periodic: true })
    // A decreasing flat sequence leaves no knot inside [first, last]: the compact list is empty.
    const empty = { type: 'bspline_curve', degree: 1, knotVector: [3, 2, 1] }
    const withNaN = {
        type: 'bspline_curve',
        degree: 1,
        knotVector: [0, 0, Number.NaN, 1, 2, 2]
    }
    const own = {
        type: 'bspline_curve',
        degree: 2,
        knotVector: [0, 0, 0, 1, 2, 2, 2],
        knots: [0, 1, 2],
        multiplicities: [3, 1, 3]
    }
    const ownEmpty = {
        type: 'bspline_curve',
        degree: 1,
        knotVector: [0, 0, 1, 1],
        knots: [],
        multiplicities: []
    }
    const curves = [long, short, middle, periodic, empty, withNaN, own, ownEmpty, long, empty, short]

    const compared = compareSequenceWithReference([...curves, ...curves], [Number.NaN, -7, 99, 0.3, 1.25, 2.75, -0.25])
    assert.ok(compared > 1000)
    for (const curve of curves) {
        assert.equal(BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, 0.3, [0.4, 0.5]), null)
        assert.equal(BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, 0.3, undefined), null)
    }
})

test('knots above the last knot of a longer earlier vector are located by the current knot count', () => {
    const long = flatCurve(3, [0, 0.1, 0.25, 0.4, 0.4 + 2e-10, 0.6, 0.75, 0.9, 1.5, 2], [4, 1, 2, 3, 1, 1, 2, 1, 3, 4])
    // Both shorter lists lie entirely above 2, the last knot of the long list. An entry the long list
    // left behind is therefore smaller than every live knot and would end the last-knot test and the
    // knot search too early if it were read as the last compact knot.
    const above = flatCurve(1, [2.5, 3, 3.5, 4, 4.5], [2, 1, 1, 1, 2])
    const periodicAbove = flatCurve(1, [2.5, 3, 3.5, 4, 4.5, 5, 5.5], [1, 1, 1, 1, 1, 1, 1], { periodic: true })
    const compared = compareSequenceWithReference([long, above, long, periodicAbove, long, above], [Number.NaN, -7, 99, 2.75, 3.25, 4.25])
    assert.ok(compared > 300)

    BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(long, 0.5, [0.5, 9])
    assert.deepEqual(BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(above, 3.75, [3.75, 9]), { span: 3, parameter: 3.75 })
    BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(long, 0.5, [0.5, 9])
    assert.deepEqual(BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(above, 3.75, [0, 3.75]), { span: 3, parameter: 3.75 })
})

test('trim bounds outside the knot range keep the knot count of the current vector', () => {
    const long = flatCurve(3, [0, 0.1, 0.25, 0.4, 0.4 + 2e-10, 0.6, 0.75, 0.9, 1.5, 2], [4, 1, 2, 3, 1, 1, 2, 1, 3, 4])
    // The last multiplicity equals the degree, so the flat index before the last knot group is a valid
    // supplied span and spline evaluation setup does not relocate it.
    const unclamped = flatCurve(1, [3, 3.5, 4, 4.5], [2, 1, 1, 1])
    // With degree zero every flat index is a valid supplied span, including the last one.
    const stepwise = flatCurve(0, [0, 1, 2, 3], [1, 1, 1, 1])
    const periodic = flatCurve(2, [-0.5, 0, 0.5, 1, 1.5, 2, 2.5], [1, 1, 1, 1, 1, 1, 1], { periodic: true })
    /** @type {[object, number, number[], {span: number|null, parameter: number}][]} */
    const cases = [
        // Upper trim past the last knot: To is clamped to the knot count and From steps back before the last knot.
        [unclamped, 9, [-50, 9], { span: 3, parameter: 9 }],
        [unclamped, 9, [9, 50], { span: 2, parameter: 9 }],
        // Lower trim past the last knot: From is the knot count itself.
        [stepwise, 9, [9, 50], { span: 3, parameter: 9 }],
        [stepwise, 9, [-50, 9], { span: 2, parameter: 9 }],
        // A non-finite bound is not wrapped into the period, so a periodic curve also reaches the past-last branch.
        [periodic, Infinity, [Infinity, 50], { span: 4, parameter: Infinity }],
        [periodic, Infinity, [-50, Infinity], { span: 3, parameter: Infinity }],
        [periodic, -Infinity, [-Infinity, 50], { span: 2, parameter: -Infinity }]
    ]
    for (const [curve, parameter, bounds, expected] of cases) {
        // Leave the ten knots of the long vector in the reused storage before every query.
        BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(long, 0.5, [0.5, 9])
        const label = `degree ${curve.degree}, parameter ${parameter}, bounds ${bounds}`
        const state = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, parameter, bounds)
        assertSameState(state, referenceBoundaryState(curve, parameter, bounds), label)
        assertSameState(state, expected, label)
    }
})

test('interleaved random knot vectors of varying length match freshly built compact knots', () => {
    const random = seededRandom(20261203)
    const curves = []
    for (let index = 0; index < 80; index += 1) {
        curves.push(randomFlatCurve(random))
    }
    const offsets = [0, 0, 2e-10, -2e-10, 6e-10, -6e-10, 0.1, -0.1, 0.3, 1.5, -1.5, 7, -7]
    const special = [Number.NaN, Infinity, -Infinity]
    let compared = 0
    let located = 0
    for (let query = 0; query < 6000; query += 1) {
        const curve = curves[Math.floor(random() * curves.length)]
        const flat = curve.knotVector
        const parameter =
            random() < 0.05
                ? special[Math.floor(random() * special.length)]
                : flat[Math.floor(random() * flat.length)] + offsets[Math.floor(random() * offsets.length)]
        const bounds = random() < 0.5 ? [parameter, 50] : [-50, parameter]
        const state = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, parameter, bounds)
        assertSameState(
            state,
            referenceBoundaryState(curve, parameter, bounds),
            `query ${query}: ${JSON.stringify(curve)}, bounds ${bounds}`
        )
        compared += 1
        if (Number.isInteger(state.span)) {
            located += 1
        }
    }
    assert.equal(compared, 6000)
    // Most queries must end in a located span, so the comparison is not dominated by degenerate states.
    assert.ok(located > 4000, `${located} located spans`)
})

test('an empty compact list never reads values left by a longer knot vector', () => {
    const long = flatCurve(1, [0, 1, 2, 3, 4, 5], [2, 1, 1, 1, 1, 2])
    const empty = { type: 'bspline_curve', degree: 1, knotVector: [3, 2, 1] }
    assert.deepEqual(BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(long, 2.5, [2.5, 4]), { span: 3, parameter: 2.5 })
    // Stale storage would locate 2 between the long vector's knots instead of propagating NaN.
    const state = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(empty, 2, [2, 5])
    assertSameState(state, referenceBoundaryState(empty, 2, [2, 5]), 'empty compact list')
    assert.ok(Number.isNaN(state.span))
})

test('degenerate knot lists never read entries left by a longer knot vector', () => {
    const long = flatCurve(3, [0, 0.1, 0.25, 0.4, 0.4 + 2e-10, 0.6, 0.75, 0.9, 1.5, 2], [4, 1, 2, 3, 1, 1, 2, 1, 3, 4])
    // A missing leading knot meets an empty compact list, whose absent last knot compares equal to it:
    // the entry is skipped instead of becoming a compact knot, so the list is [0, 1, 2].
    const leadingGap = { type: 'bspline_curve', degree: 1, knotVector: [undefined, 0, 0, 1, 2, 2] }
    // One knot that compares with nothing: the search stays on it and must not walk on to the long
    // vector's second knot 0.1, which equals the queried parameter.
    const incomparable = { type: 'bspline_curve', degree: 0, knotVector: [Number.NaN] }
    // Compact knots without multiplicities only supply the end knots of the priority test; the list is
    // rebuilt from the flat knots, whose last knot 2 then selects the last-knot branch.
    const knotsOnly = { type: 'bspline_curve', degree: 0, knotVector: [0, 1, 2], knots: [0, 5] }
    /** @type {[object, number, number[], {span: number|null, parameter: number}][]} */
    const cases = [
        [leadingGap, 1.5, [1.5, 50], { span: 2, parameter: 1.5 }],
        [leadingGap, 1.5, [-50, 1.5], { span: 2, parameter: 1.5 }],
        [incomparable, 0.1, [0.1, 50], { span: 0, parameter: 0.1 }],
        [knotsOnly, 2, [2, 50], { span: 2, parameter: 2 }],
        [knotsOnly, 2, [-50, 2], { span: 1, parameter: 2 }]
    ]
    for (const [curve, parameter, bounds, expected] of cases) {
        BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(long, 0.5, [0.5, 9])
        const label = `knots ${curve.knotVector}, parameter ${parameter}, bounds ${bounds}`
        const state = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, parameter, bounds)
        assertSameState(state, referenceBoundaryState(curve, parameter, bounds), label)
        assertSameState(state, expected, label)
    }
})

test('boundary states follow flat knots edited in place between queries', () => {
    const curve = flatCurve(1, [0, 1, 2, 3], [2, 1, 1, 2])
    const before = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, 1.5, [1.5, 3])
    assertSameState(before, referenceBoundaryState(curve, 1.5, [1.5, 3]), 'before edit')
    curve.knotVector[2] = 1.75
    curve.knotVector[3] = 1.75
    const after = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, 1.5, [1.5, 3])
    assertSameState(after, referenceBoundaryState(curve, 1.5, [1.5, 3]), 'after edit')
    assert.notEqual(after.span, before.span)
})
