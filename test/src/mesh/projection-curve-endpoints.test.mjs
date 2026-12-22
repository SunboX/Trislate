import test from 'node:test'
import assert from 'node:assert/strict'

import { evaluateProjectionCurveEndpoints } from '../../../src/mesh/sampler/bspline/rails/projection-curve-endpoints.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'

/**
 * Reference: always transfers a full working copy of the curve and evaluates every domain entry.
 * @param {object} curve Source-coordinate curve descriptor.
 * @param {number[]} domain Retained parameter interval.
 * @param {number} scale Reference working units per source coordinate unit.
 * @param {boolean} [workingParameters=false] Whether the interval already uses transferred parameter units.
 * @returns {{first: number[]|undefined, last: number[]|undefined}} Reference endpoint values.
 */
function referenceEndpoints(curve, domain, scale, workingParameters = false) {
    let workingCurve
    if (curve.type === 'bspline_curve') {
        workingCurve = { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
    } else {
        workingCurve = {
            ...curve,
            origin: curve.origin.map((value) => value * scale),
            ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
            ...(['ellipse', 'hyperbola'].includes(curve.type)
                ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale }
                : {}),
            ...(curve.type === 'parabola' ? { focalLength: curve.focalLength * scale } : {})
        }
    }
    const points = domain.map((parameter) =>
        curve.type === 'bspline_curve'
            ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter)
            : CurveGeometry.evaluatePoint(
                  workingCurve,
                  !workingParameters && ['line', 'parabola'].includes(curve.type) ? parameter * scale : parameter
              )
    )
    return { first: points[0], last: points[1] }
}

/**
 * Asserts that two endpoint values hold the same binary64 components.
 * @param {number[]|undefined} actual Evaluated endpoint.
 * @param {number[]|undefined} expected Reference endpoint.
 * @param {string} label Case description for failure messages.
 * @returns {void}
 */
function assertSamePoint(actual, expected, label) {
    if (expected === undefined) {
        assert.equal(actual, undefined, label)
        return
    }
    assert.ok(Array.isArray(actual), label)
    assert.equal(actual.length, expected.length, label)
    for (let index = 0; index < expected.length; index += 1) {
        assert.ok(Object.is(actual[index], expected[index]), `${label} component ${index}: ${actual[index]} !== ${expected[index]}`)
    }
}

/**
 * Builds a deterministic pseudo-random generator.
 * @param {number} seed Initial 32-bit state.
 * @returns {() => number} Generator of values in [0, 1).
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return state / 4294967296
    }
}

/**
 * Builds one clamped B-spline curve descriptor with uneven interior knots.
 * @param {() => number} random Random source.
 * @param {number} degree Curve degree.
 * @param {number} poleCount Number of control points.
 * @param {boolean} rational Whether to attach varying weights.
 * @returns {object} B-spline curve descriptor.
 */
function buildBspline(random, degree, poleCount, rational) {
    const controlPoints = []
    for (let index = 0; index < poleCount; index += 1) {
        controlPoints.push([random() * 20 - 10, random() * 20 - 10, random() * 20 - 10])
    }
    const knotVector = []
    for (let index = 0; index <= degree; index += 1) {
        knotVector.push(0)
    }
    let knot = 0
    for (let index = 0; index < poleCount - degree - 1; index += 1) {
        knot += 0.1 + random()
        knotVector.push(knot)
    }
    knot += 0.1 + random()
    for (let index = 0; index <= degree; index += 1) {
        knotVector.push(knot)
    }
    return {
        type: 'bspline_curve',
        degree,
        controlPoints,
        knotVector,
        weights: rational ? controlPoints.map(() => 0.5 + random()) : null,
        domain: [0, knot]
    }
}

const FRAME = { origin: [1.5, -2.25, 0.125], xAxis: [1, 0, 0], yAxis: [0, 0.6, 0.8] }
const ANALYTIC_CURVES = [
    { type: 'line', origin: [0.1, -0, 3.3], direction: [0.6, 0, 0.8] },
    { type: 'circle', ...FRAME, radius: 2.7 },
    { type: 'ellipse', ...FRAME, majorRadius: 3.1, minorRadius: 1.3 },
    { type: 'hyperbola', ...FRAME, majorRadius: 2.2, minorRadius: 0.9 },
    { type: 'parabola', ...FRAME, focalLength: 0.75 }
]
const SCALES = [1, 25.4, 0.001, 1000]
const DOMAINS = [[], [0.25], [0.25, 1.75], [1.75, 0.25], [0.5, 0.5], [0, 2, 5], [-0, 3.25], [Number.NaN, 1], [-4, 9]]

test('analytic projection endpoints match the full working-copy reference', () => {
    for (const curve of ANALYTIC_CURVES) {
        for (const scale of SCALES) {
            for (const domain of DOMAINS) {
                for (const workingParameters of [false, true]) {
                    const snapshot = structuredClone(curve)
                    const label = `${curve.type} scale ${scale} domain [${domain}] working ${workingParameters}`
                    const expected = referenceEndpoints(curve, domain, scale, workingParameters)
                    const actual = evaluateProjectionCurveEndpoints(curve, domain, scale, workingParameters)
                    assertSamePoint(actual.first, expected.first, `${label} first`)
                    assertSamePoint(actual.last, expected.last, `${label} last`)
                    assert.deepEqual(curve, snapshot, `${label} leaves the descriptor unchanged`)
                    assert.notEqual(actual.first, curve.origin, `${label} returns an owned point`)
                    assert.notEqual(actual.last, curve.origin, `${label} returns an owned point`)
                }
            }
        }
    }
})

test('B-spline projection endpoints match the full working-copy reference', () => {
    const random = createRandom(20261203)
    const shapes = [
        [1, 2],
        [1, 5],
        [2, 3],
        [2, 7],
        [3, 4],
        [3, 9],
        [5, 6],
        [5, 11]
    ]
    for (const [degree, poleCount] of shapes) {
        for (const rational of [false, true]) {
            const curve = buildBspline(random, degree, poleCount, rational)
            const [first, last] = curve.domain
            const interiorKnot = curve.knotVector[degree + 1]
            const domains = [
                [],
                [first],
                [first, last],
                [last, first],
                [interiorKnot, interiorKnot],
                [first + (last - first) * random(), first + (last - first) * random()],
                [first - 0.5, last + 0.5],
                [Number.NaN, last],
                [first, last, first + 0.1]
            ]
            for (const scale of SCALES) {
                for (const domain of domains) {
                    const snapshot = structuredClone(curve)
                    const label = `degree ${degree} poles ${poleCount} rational ${rational} scale ${scale} domain [${domain}]`
                    const expected = referenceEndpoints(curve, domain, scale)
                    const actual = evaluateProjectionCurveEndpoints(curve, domain, scale)
                    assertSamePoint(actual.first, expected.first, `${label} first`)
                    assertSamePoint(actual.last, expected.last, `${label} last`)
                    assert.deepEqual(curve, snapshot, `${label} leaves the descriptor unchanged`)
                    for (const point of [actual.first, actual.last]) {
                        assert.ok(point === undefined || !curve.controlPoints.includes(point), `${label} returns an owned point`)
                    }
                }
            }
        }
    }
})

test('B-spline endpoints follow poles edited in place between calls', () => {
    const random = createRandom(7)
    const curve = buildBspline(random, 3, 8, false)
    const domain = [curve.domain[0] + 0.05, curve.domain[1] - 0.05]
    const before = evaluateProjectionCurveEndpoints(curve, domain, 1)
    for (const point of curve.controlPoints) {
        point[0] += 3
        point[2] *= -2
    }
    const expected = referenceEndpoints(curve, domain, 1)
    const after = evaluateProjectionCurveEndpoints(curve, domain, 1)
    assertSamePoint(after.first, expected.first, 'edited first')
    assertSamePoint(after.last, expected.last, 'edited last')
    assert.notDeepEqual(after, before)
})

test('signed zeros and repeated poles survive the unit-scale path', () => {
    const curve = {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: [
            [-0, -0, -0],
            [-0, -0, -0],
            [-0, -0, -0]
        ],
        knotVector: [0, 0, 1, 2, 2],
        weights: null,
        domain: [0, 2]
    }
    for (const scale of [1, 2]) {
        const expected = referenceEndpoints(curve, [0, 2], scale)
        const actual = evaluateProjectionCurveEndpoints(curve, [0, 2], scale)
        assertSamePoint(actual.first, expected.first, `scale ${scale} first`)
        assertSamePoint(actual.last, expected.last, `scale ${scale} last`)
    }
})

test('descriptors outside the unit-scale guards keep the copying behavior', () => {
    assert.throws(() => evaluateProjectionCurveEndpoints({ type: 'bspline_curve', degree: 1 }, [0, 1], 1), TypeError)
    assert.throws(() => evaluateProjectionCurveEndpoints({ type: 'circle', radius: 1 }, [0, 1], 1), TypeError)
    assert.throws(() => referenceEndpoints({ type: 'bspline_curve', degree: 1 }, [0, 1], 1), TypeError)
    assert.throws(() => referenceEndpoints({ type: 'circle', radius: 1 }, [0, 1], 1), TypeError)
})
