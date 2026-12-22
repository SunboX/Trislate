import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { GeometryMath } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('a single knot span remains the only interval across natural bounds, extrapolation and working scales', () => {
    for (const degree of [1, 2, 3, 5, 9]) {
        for (const [first, last] of [
            [0, 1],
            [-0.7, 1.3],
            [1e6, 1e6 + 0.01],
            [-1e100, 1e100]
        ]) {
            const knots = [...new Array(degree + 1).fill(first), ...new Array(degree + 1).fill(last)]
            for (const parameter of [-Number.MAX_VALUE, first, -0, 0, first * 0.5 + last * 0.5, last, Number.MAX_VALUE]) {
                assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter), degree)
            }
            for (const parameter of [NaN, Infinity, -Infinity]) assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter), null)
        }
    }
})

test('multiple spans retain reference coincident-knot selection on both sides of an interior knot', () => {
    const knots = [0, 0, 0, 0, 0.5, 1, 1, 1, 1]
    assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 3, 0), 3)
    assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 3, 0.5 - Number.EPSILON), 3)
    assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 3, 0.5 - Number.EPSILON / 4), 4)
    assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 3, 0.5), 4)
    assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 3, 1), 4)
})

test('multi-span search identifies the reference derivative interval at knots, neighboring values and extrapolated parameters', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    for (const step of [1 / 64, 1, 32]) {
        const knots = Array.from({ length: 25 }, (_, index) => index * step)
        const multiplicities = knots.map((_, index) => (index === 0 || index === knots.length - 1 ? 2 : 1))
        // In segment i, the exact derivative of this degree-one Y coordinate is i.
        const curve = {
            degree: 1,
            knots,
            multiplicities,
            domain: [knots[0], knots.at(-1)],
            controlPoints: knots.map((x, i) => [x, (step * i * (i - 1)) / 2, -0])
        }
        const flatKnots = knots.flatMap((knot, i) => Array(multiplicities[i]).fill(knot))
        const parameters = [-step, -0]
        for (const knot of knots.slice(1, -1)) {
            const spacing = BsplineKnotInsertion.knotComparisonEpsilon(knot)
            parameters.push(knot - 3 * spacing, knot - spacing, knot, knot + spacing)
        }
        parameters.push(knots.at(-1), 2 * knots.at(-1))
        const result = reference.TraceBSplineCurveProjection({ curve, point: curve.controlPoints[0], precision: 1e-7, parameters })
        assert.equal(result.success, true)
        for (const sample of result.evaluations) {
            assert.equal(BsplineSurfacePolynomial.locateCacheSpan(flatKnots, 1, sample.parameter) - 1, sample.adaptorD1Only[1])
        }
    }
})

test('curve positions agree at and around repeated knots in both sampling directions', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    for (const degree of [1, 2, 3, 5]) {
        const knots = [-2, -0, 0.5, 1, 2]
        const multiplicities = [degree + 1, degree, 1, degree, degree + 1]
        const knotVector = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
        const controlPoints = Array.from({ length: knotVector.length - degree - 1 }, (_, index) => [
            ((index * 5) % 11) - 2, ((index * 7) % 5) - 4, ((index * 13) % 9) - 4
        ])
        const forward = [-3, -2, -1.125, -0, 0, Number.MIN_VALUE]
        for (const knot of knots.slice(2, -1)) {
            const spacing = BsplineKnotInsertion.knotComparisonEpsilon(knot)
            forward.push(knot - spacing, knot, knot + spacing)
        }
        forward.push(1.5, 2, 3)
        const parameters = [...forward, ...forward.toReversed()]
        for (const weights of [null, controlPoints.map((_, index) => 1 + (index % 3) / 2)]) {
            const curve = { type: 'bspline_curve', degree, knots, multiplicities, knotVector, controlPoints, domain: [-2, 2] }
            if (weights) curve.weights = weights
            const trace = reference.TraceBSplineCurveProjection({ curve, point: [0, 0, 0], precision: 1e-7, parameters })
            assert.equal(trace.success, true)
            assert.equal(trace.evaluations.length, parameters.length)
            for (const sample of trace.evaluations) {
                assert.deepEqual(BsplineCurve.evaluateParametricPosition(curve, sample.parameter, { clampParameter: false }), sample.d0Point)
            }
        }
    }
})

test('span hints validate the current knots after edits, across curves and during nested evaluation', () => {
    const knots = [0, 0, 0.1, 0.5, 0.8, 1, 1]
    const other = [-1, -1, 1, 2, 3, 5, 9, 9]
    let nestedReads = 0
    Object.defineProperty(knots, 2, {
        get() {
            nestedReads++
            assert.equal(GeometryMath.findBsplineSpan(other, 5, 1, 4), 4)
            assert.equal(BsplineSurfacePolynomial.locateCacheSpan(other, 1, 4), 4)
            return 0.1
        }
    })
    for (const [middleKnot, parameter, expected] of [
        [0.5, 0.6, 3], [0.7, 0.6, 2], [0.2, 0.3, 3], [0.8, 0.8, 4], [0.5, -0, 1], [0.5, 1, 4]
    ]) {
        knots[3] = middleKnot
        assert.equal(GeometryMath.findBsplineSpan(knots, 4, 1, parameter), expected)
        assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 1, parameter), expected)
    }
    assert.ok(nestedReads > 0)
    assert.equal(GeometryMath.findBsplineSpan(knots, 4, 1, NaN), 3)
    assert.equal(GeometryMath.findBsplineSpan(knots, 4, 1, -Infinity), 1)
    assert.equal(GeometryMath.findBsplineSpan(knots, 4, 1, Infinity), 4)
    for (const parameter of [NaN, -Infinity, Infinity]) assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 1, parameter), null)
})

test('cache lookup uses the original parameter magnitude across a near-knot hit and a coincident span', () => {
    const knots = [0, 0, 0.5, 0.501, 5, 1e15, 1e15]
    const parameter = 0.5 - 2 ** -8
    assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 1, parameter), 1)
    // The reference spacing at 1e14 is 1/64. Both the upper gap and the
    // following short span fit within it, so knot span lookup advances twice.
    assert.equal(BsplineKnotInsertion.knotComparisonEpsilon(1e14), 1 / 64)
    assert.equal(BsplineSurfacePolynomial.locateCacheSpan(knots, 1, parameter, 1e14), 3)
})
