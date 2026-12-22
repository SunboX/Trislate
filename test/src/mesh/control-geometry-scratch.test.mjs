import assert from 'node:assert/strict'
import test from 'node:test'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { ControlSurfaceEvaluation } from '../../../src/mesh/sampler/bspline/refinement/control-surface.mjs'
import { computeControlTriangleNormal } from '../../../src/mesh/sampler/bspline/refinement/control-triangle-geometry.mjs'

const UNCLAMPED = Object.freeze({ clampUv: false })

/**
 * Builds a clamped tensor surface with unequal spans, a repeated interior knot and optional weights.
 * @param {number} degree Degree in both directions.
 * @param {boolean} rational Whether to attach non-uniform weights.
 * @returns {object} B-spline surface descriptor.
 */
function createSurface(degree, rational) {
    const count = degree + 4
    return {
        type: 'bspline_surface',
        uDegree: degree,
        vDegree: degree,
        uKnotVector: [...new Array(degree + 1).fill(-0.7), -0.13, 0.42, 0.42, ...new Array(degree + 1).fill(1.3)],
        vKnotVector: [...new Array(degree + 1).fill(-0.3), 0.27, 0.6, 0.81, ...new Array(degree + 1).fill(1.7)],
        uDomain: [-0.7, 1.3],
        vDomain: [-0.3, 1.7],
        uPeriodic: false,
        vPeriodic: false,
        controlPoints: Array.from({ length: count }, (_, u) =>
            Array.from({ length: count }, (_, v) => [u * 0.73, v * 1.13, Math.sin(u * 0.9 + v * 0.7)])
        ),
        weights: rational ? Array.from({ length: count }, (_, u) => Array.from({ length: count }, (_, v) => 0.7 + ((u + 2 * v) % 5) * 0.13)) : null
    }
}

test('a located B-spline control point equals the placement of the cached untransformed point', () => {
    const transform = [
        [0.36, -0.48, 0.8, 12.5],
        [0.8, 0.6, 0, -3.25],
        [-0.48, 0.64, 0.6, 0.125],
        [0, 0, 0, 1]
    ]
    for (const degree of [1, 2, 3]) {
        for (const rational of [false, true]) {
            const surface = createSurface(degree, rational)
            for (const u of [-0.71, -0.7, -0.13, -0, 0.35, 0.42, 1.3, 1.31, Number.NaN]) {
                for (const v of [-0.3, 0, 0.27, 0.6, 0.81, 1.7, 1.75]) {
                    const uv = [u, v]
                    const cached = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, UNCLAMPED)
                    const actual = ControlSurfaceEvaluation.evaluateControlPoint(surface, uv, undefined, transform)
                    if (cached === null) {
                        // The general path still answers through the analytic evaluator.
                        assert.ok(Array.isArray(actual))
                        continue
                    }
                    assert.deepEqual(actual, AffineTransform.point(cached, transform), `uv ${uv}`)
                    assert.deepEqual(ControlSurfaceEvaluation.evaluateControlPoint(surface, uv, undefined, null), cached)
                }
            }
        }
    }
})

test('a supplied normal destination receives the same unit normal and is left alone for a degenerate triangle', () => {
    const node = (uv, position) => ({ uv, position, workingPosition: position.map((value) => value * 1000) })
    const cases = [
        [node([0, 0], [0, 0, 0]), node([1, 0], [1, 0, 0.2]), node([0, 1], [0, 1, -0.3])],
        [node([0.1, 0.2], [1e-3, 2e-3, 0]), node([0.4, 0.2], [4e-3, 2e-3, 1e-4]), node([0.1, 0.9], [1e-3, 9e-3, -2e-4])],
        // Coincident positions and collinear UVs are degenerate.
        [node([0, 0], [0, 0, 0]), node([1, 0], [0, 0, 0]), node([0, 1], [0, 1, 0])],
        [node([0, 0], [0, 0, 0]), node([1, 1], [1, 0, 0]), node([2, 2], [0, 1, 0])]
    ]
    for (const [first, second, third] of cases) {
        for (const [scale, working] of [
            [1, false],
            [1000, false],
            [1, true]
        ]) {
            const expected = computeControlTriangleNormal(first, second, third, scale, working)
            const out = new Float64Array([7, 8, 9])
            const actual = computeControlTriangleNormal(first, second, third, scale, working, out)
            if (expected === null) {
                assert.equal(actual, null)
                assert.deepEqual([...out], [7, 8, 9])
                continue
            }
            assert.equal(actual, out)
            assert.deepEqual([...out], expected)
        }
    }
})
