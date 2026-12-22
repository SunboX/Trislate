import assert from 'node:assert/strict'
import test from 'node:test'

import { BsplineCurveSpanEntries } from '../../../src/brep/surfaces/bspline/curves/curve-span-entries.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'

/**
 * Builds a clamped curve with unequal spans, a repeated interior knot and optional varying weights.
 * @param {number} degree Curve degree.
 * @param {boolean} rational Whether to attach non-uniform weights.
 * @param {number} [dimension=3] Pole coordinate count (2 for a pcurve).
 * @returns {object} B-spline curve descriptor.
 */
function createCurve(degree, rational, dimension = 3) {
    const knotVector = [...new Array(degree + 1).fill(-0.4), 0.15, 0.15, 0.62, ...new Array(degree + 1).fill(1.9)]
    const count = knotVector.length - degree - 1
    return {
        type: 'bspline_curve',
        degree,
        periodic: false,
        knotVector,
        domain: [-0.4, 1.9],
        controlPoints: Array.from({ length: count }, (_, i) => [0.7 * i, Math.cos(i * 1.3), -0.4 * i * i].slice(0, dimension)),
        weights: rational ? Array.from({ length: count }, (_, i) => 0.6 + ((3 * i) % 4) * 0.21) : null
    }
}

/**
 * Evaluates a span point exactly as the coefficient-table evaluator did before the scratch rewrite.
 * @param {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry.
 * @param {number} localParameter Normalized span coordinate.
 * @returns {number[]} Reference XYZ point.
 */
function referencePoint(entry, localParameter) {
    if (entry.dimension !== 4) {
        return BsplineSurfacePolynomial.evaluateCachePolynomial(localParameter, entry.degree, entry.dimension, entry.coefficients)
    }
    const point = BsplineSurfacePolynomial.evaluateCachePolynomialInto(localParameter, entry.degree, 4, entry.coefficients, [0, 0, 0, 0])
    return [point[0] / point[3], point[1] / point[3], point[2] / point[3]]
}

/**
 * Serializes numbers with signed zeros and non-finite values kept distinct.
 * @param {unknown} value Array of numbers.
 * @returns {string} Exact text.
 */
function exact(value) {
    return JSON.stringify(Array.from(value), (key, item) =>
        typeof item === 'number' && (Object.is(item, -0) || !Number.isFinite(item)) ? String(Object.is(item, -0) ? '-0' : item) : item
    )
}

test('span points and UVs at a curve parameter equal the local-coordinate evaluation bit for bit', () => {
    for (const degree of [1, 2, 3, 5]) {
        for (const rational of [false, true]) {
            const curve = createCurve(degree, rational)
            const count = curve.controlPoints.length
            for (let span = degree; span < count; span += 1) {
                const entry = BsplineCurveSpanEntries.resolve(curve, span, degree, count)
                if (!entry) {
                    continue
                }
                const end = entry.spanStart + entry.spanLength
                for (const parameter of [
                    entry.spanStart,
                    -0,
                    0.15,
                    (entry.spanStart + end) / 2,
                    end,
                    end + 0.3,
                    entry.spanStart - 0.2,
                    Number.NaN
                ]) {
                    const local = (parameter - entry.spanStart) / entry.spanLength
                    const expected = referencePoint(entry, local)
                    const label = `degree ${degree} rational ${rational} span ${span} parameter ${parameter}`
                    assert.equal(exact(BsplineCurveSpanEntries.evaluatePointAtParameter(entry, parameter)), exact(expected), label)
                    assert.equal(exact(BsplineCurveSpanEntries.evaluatePoint(entry, local)), exact(expected), label)
                    const uv = new Float64Array(4).fill(3)
                    BsplineCurveSpanEntries.writeUvAtParameter(entry, parameter, uv, 1)
                    assert.equal(exact(uv), exact([3, expected[0], expected[1], 3]), label)
                    BsplineCurveSpanEntries.writeUv(entry, local, uv, 2)
                    assert.equal(exact(uv.subarray(2)), exact(expected.slice(0, 2)), label)
                }
            }
        }
    }
})

test('adaptor UV writes and grid points keep their cached-point values', () => {
    for (const rational of [false, true]) {
        const pcurve = createCurve(3, rational, 2)
        const bounds = pcurve.domain
        for (const parameter of [-0.39, 0.1, 0.15, 0.4, 1.2, 1.89]) {
            const out = [0.5, 0.5, 0.5]
            BsplineCurve.writeAdaptorUv(pcurve, parameter, bounds, null, out, 1)
            const point = BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, bounds)
            assert.equal(exact(out.slice(1)), exact(point.slice(0, 2)), `rational ${rational} parameter ${parameter}`)
        }
        const curve = createCurve(3, rational)
        const entry = BsplineCurveSpanEntries.resolve(curve, 6, 3, curve.controlPoints.length)
        for (const local of [0, 0.25, -0, 1, 1.5]) {
            const grid = BsplineCurve.evaluateCachedGridPoint(curve, entry.spanStart + 0.5 * entry.spanLength, local, 0)
            assert.equal(exact(grid), exact(referencePoint(entry, local)), `grid local ${local}`)
        }
    }
})
