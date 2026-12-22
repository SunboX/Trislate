import { PlanarCurveIntersections } from '../../../src/brep/intersections/curve-intersections.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Builds a quadratic Bézier graph with x(t) = t on the unit interval.
 * @param {number[]} ordinates Three control-point heights.
 * @returns {object} Bounded spline with its planar differential evaluator.
 */
function quadratic(ordinates) {
    const basis = {
        type: 'bspline_curve', degree: 2, knotVector: [0, 0, 0, 1, 1, 1], domain: [0, 1],
        controlPoints: ordinates.map((height, index) => [index / 2, height, 0])
    }
    return {
        ...basis,
        /**
         * Evaluates the planar trace.
         * @param {number} parameter Horizontal coordinate.
         * @returns {number[]} Position in the spline plane.
         */
        value(parameter) {
            return BsplineCurve.evaluatePoint(basis, parameter).slice(0, 2)
        },
        /**
         * Evaluates the tangency data used to distinguish crossings and overlaps.
         * @param {number} parameter Horizontal coordinate.
         * @returns {{point: number[], d1: number[], d2: number[]}} Point, velocity and acceleration.
         */
        derivatives(parameter) {
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(basis, parameter, 2)
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}

test('overlapping trims retain the common interval and no spurious isolated crossings', () => {
    const curve = quadratic([0, 2, 0])
    assert.deepEqual(PlanarCurveIntersections.intersect(curve, [0, 1], curve, [0, 1]), { points: [], segments: [[0, 1, 0, 1]] })
    const line = quadratic([1, 1, 1])
    for (const [first, last] of [[0.2, 0.8], [0.25, 1]]) {
        const { points, segments } = PlanarCurveIntersections.intersect(line, [0, 1], line, [first, last])
        assert.deepEqual(points, [])
        assert.equal(segments.length, 1)
        assert.ok(segments[0].every((value, i) => Math.abs(value - (i % 2 ? last : first)) < 1e-12))
    }
    assert.deepEqual(PlanarCurveIntersections.intersect(curve, [0, 0.45], curve, [0.7, 1]), { points: [], segments: [] })
    const { points, segments } = PlanarCurveIntersections.intersect(curve, [0, 0.45], curve, [0.45, 0.9])
    assert.equal(points.length, 1)
    assert.deepEqual(segments, [])
    assert.deepEqual(points[0].slice(2), [2, 0])
    assert.ok(points[0].slice(0, 2).every((parameter) => Math.abs(parameter - 0.45) < 1e-12))
})

test('the parabola y = 4t(1-t) touches its maximum once and crosses each lower positive level twice', () => {
    const parabola = quadratic([0, 2, 0])
    for (const height of [0.4, 0.75, 1, 1.2]) {
        const level = quadratic([height, height, height])
        const delta = Math.sqrt(1 - height) / 2
        const roots = height > 1 ? [] : height === 1 ? [0.5] : [0.5 - delta, 0.5 + delta]
        const { points, segments } = PlanarCurveIntersections.intersect(parabola, [0, 1], level, [0, 1])
        assert.equal(points.length, roots.length)
        assert.deepEqual(segments, [])
        for (const [i, [u, v, first, second]] of points.entries()) {
            assert.ok(Math.abs(u - roots[i]) < 1e-10 && Math.abs(v - roots[i]) < 1e-10)
            assert.deepEqual([first, second], [1, 1])
        }
    }
})
