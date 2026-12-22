import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { BsplineEvaluationTrace } from '../../../src/brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'

const KNOTS = [0, 0.25, 0.25, 0.7, 1]

/**
 * Builds a clamped code-owned curve with a repeated interior knot.
 * @param {number} degree Curve degree.
 * @param {boolean} rational Whether to attach varying weights.
 * @param {number} components Coordinates per pole, two for a pcurve and three for a space curve.
 * @returns {object} B-spline curve descriptor.
 */
function createCurve(degree, rational, components) {
    const inner = degree === 1 ? [0.25, 0.7] : KNOTS.slice(1, -1)
    const knotVector = [...Array(degree + 1).fill(0), ...inner, ...Array(degree + 1).fill(1)]
    const count = knotVector.length - degree - 1
    const controlPoints = Array.from({ length: count }, (_, index) =>
        [index * 1.37 - 2, Math.sin(index * 1.9) * 3, 0.1 + index * index * 0.07].slice(0, components)
    )
    const curve = { type: 'bspline_curve', degree, knotVector, controlPoints, domain: [0, 1], periodic: false }
    if (rational) {
        curve.weights = controlPoints.map((_, index) => 1 + (index % 3) * 0.17)
    }
    return curve
}

/**
 * Returns parameters inside spans, exactly on and one unit in the last place beside knots, and outside the domain.
 * @returns {number[]} Parameters in an order that revisits spans.
 */
function parameters() {
    const beside = KNOTS.flatMap((knot) => [knot, knot - knot * 2 ** -53, knot + (knot || 1) * 2 ** -52, knot - 2 ** -50, knot + 2 ** -50])
    return [0.1, 0.11, 0.3, 0.31, 0.12, 0.9, 0.71, 0.26, ...beside, -0, -0.3, 1.4, 0.1, NaN, 0.95, Infinity, 0.5]
}

/**
 * Evaluates through a fresh descriptor outside every operation scope, which takes the complete dispatch.
 * @param {object} curve Curve descriptor.
 * @param {number} parameter Curve parameter.
 * @param {number[]} bounds Adaptor bounds.
 * @returns {number[]} Point.
 */
function reference(curve, parameter, bounds) {
    return BsplineCurve.evaluateAdaptorPoint({ ...curve }, parameter, bounds)
}

test('repeated adaptor evaluations of one descriptor equal the complete reference dispatch', () => {
    for (const degree of [1, 2, 3, 5]) {
        for (const rational of [false, true]) {
            for (const bounds of [
                [0, 1],
                [0.1, 0.71],
                [0.25, 0.9]
            ]) {
                const space = createCurve(degree, rational, 3)
                const plane = createCurve(degree, rational, 2)
                const identity = { curve: space }
                const packed = new Float64Array(5).fill(7)
                BsplineEvaluationTrace.withTraceContext(() => {
                    for (const parameter of [...parameters(), ...parameters()]) {
                        const label = `degree ${degree} rational ${rational} bounds ${bounds} at ${parameter}`
                        const expected = reference(space, parameter, bounds)
                        assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(space, parameter, bounds), expected, label)
                        assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(space, parameter, bounds, identity), expected, label)
                        const written = BsplineCurve.writeAdaptorPoint(space, parameter, bounds, null, packed, 1)
                        assert.deepStrictEqual(Array.from(written === packed ? packed.slice(1, 4) : written), expected, label)
                        // The pcurve evaluation alternates with the space curve, as in a tolerance check.
                        const uv = reference(plane, parameter, bounds)
                        const target = [3, 3, 3]
                        BsplineCurve.writeAdaptorUv(plane, parameter, bounds, null, target, 1)
                        assert.deepStrictEqual(target, [3, uv[0], uv[1]], label)
                        BsplineCurve.writeAdaptorUv(plane, parameter, bounds, identity, packed, 2)
                        assert.deepStrictEqual(Array.from(packed.slice(2, 4)), [uv[0], uv[1]], label)
                    }
                })
            }
        }
    }
})

test('an adaptor-selected span keeps its own polynomial and the endpoint rejection without bounds', () => {
    for (const rational of [false, true]) {
        const curve = createCurve(3, rational, 3)
        BsplineEvaluationTrace.withTraceContext(() => {
            for (const parameter of [0.1, 0.12, 0.6, 0.1, 0, 1, 0.9, 1.2]) {
                const span = BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, 3, parameter)
                // The reference adaptor retains a span beyond its upper knot, so the span need not contain the parameter.
                for (const selected of [span, Math.min(span + 1, curve.controlPoints.length - 1)]) {
                    for (const bounds of [[0, 1], null]) {
                        const expected = BsplineCurve.evaluateCachedSpanPoint({ ...curve }, parameter, bounds, selected)
                        assert.deepStrictEqual(BsplineCurve.evaluateCachedSpanPoint(curve, parameter, bounds, selected), expected)
                        assert.deepStrictEqual(BsplineCurve.evaluateCachedSpanPoint(curve, parameter, bounds, selected), expected)
                    }
                }
                assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(curve, parameter, [0, 1]), reference(curve, parameter, [0, 1]))
            }
        })
    }
})

test('a replaced basis and a new adaptor identity never reuse a recent polynomial', () => {
    const curve = createCurve(3, false, 3)
    BsplineEvaluationTrace.withTraceContext(() => {
        BsplineCurve.evaluateAdaptorPoint(curve, 0.1, [0, 1])
        for (const change of [
            { controlPoints: curve.controlPoints.map((point) => point.map((value) => value * 2)) },
            { knotVector: curve.knotVector.map((knot) => (knot === 0.7 ? 0.6 : knot)) },
            { weights: curve.controlPoints.map((_, index) => 1 + index * 0.3) }
        ]) {
            Object.assign(curve, change)
            for (const parameter of [0.1, 0.65, 0.12]) {
                assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(curve, parameter, [0, 1]), reference(curve, parameter, [0, 1]))
            }
        }
        // A new adaptor rebuilds its coefficients from poles edited in place.
        const first = {}
        BsplineCurve.evaluateAdaptorPoint(curve, 0.1, [0, 1], first)
        curve.controlPoints[0][0] += 5
        assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(curve, 0.1, [0, 1], {}), reference(curve, 0.1, [0, 1]))
    })
})

test('periodic parameterizations keep the complete dispatch', () => {
    const curve = { ...createCurve(3, true, 3), parameterPeriodic: true }
    BsplineEvaluationTrace.withTraceContext(() => {
        for (const parameter of [0.1, 0.1, 1.1, -0.2, 0.9]) {
            assert.deepStrictEqual(BsplineCurve.evaluateAdaptorPoint(curve, parameter, [-1, 2]), reference(curve, parameter, [-1, 2]))
        }
    })
})

test('cache tracing inside an operation scope still reports every evaluation', () => {
    const curve = createCurve(3, false, 3)
    const previous = globalThis.process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
    const log = console.log
    const lines = []
    globalThis.process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = '1'
    console.log = (...values) => lines.push(values)
    try {
        BsplineEvaluationTrace.withTraceContext(() => {
            assert.equal(BsplineEvaluationTrace.isQuiet, false)
            for (let index = 0; index < 3; index += 1) {
                BsplineCurve.evaluateAdaptorPoint(curve, 0.1, [0, 1])
            }
        })
    } finally {
        console.log = log
        if (previous === undefined) {
            delete globalThis.process.env.DEBUG_CURVE_CACHE_COEFFICIENTS
        } else {
            globalThis.process.env.DEBUG_CURVE_CACHE_COEFFICIENTS = previous
        }
    }
    assert.equal(lines.length, 3)
    assert.equal(BsplineEvaluationTrace.isQuiet, false)
    BsplineEvaluationTrace.withTraceContext(() => assert.equal(BsplineEvaluationTrace.isQuiet, true))
})
