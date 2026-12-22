import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/** Creates a tensor surface with unequal knot spans and optional rational weights. */
function createSurface(uDegree, vDegree, rational) {
    const uCount = uDegree + 3
    const vCount = vDegree + 3
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uKnotVector: [...new Array(uDegree + 1).fill(-0.7), -0.13, 0.42, ...new Array(uDegree + 1).fill(1.3)],
        vKnotVector: [...new Array(vDegree + 1).fill(-0.3), 0.27, 0.81, ...new Array(vDegree + 1).fill(1.7)],
        uDomain: [-0.7, 1.3],
        vDomain: [-0.3, 1.7],
        uPeriodic: false,
        vPeriodic: false,
        controlPoints: Array.from({ length: uCount }, (_, u) =>
            Array.from({ length: vCount }, (_, v) => [u * 0.73, v * 1.13, Math.sin(u * 0.9 + v * 0.7)])
        ),
        weights: rational ? Array.from({ length: uCount }, (_, u) => Array.from({ length: vCount }, (_, v) => 0.7 + (u + v) * 0.13)) : null
    }
}

test('distance-only B-spline evaluation preserves the exact position from the second derivative calculation', () => {
    for (const [uDegree, vDegree] of [
        [1, 1],
        [2, 3],
        [3, 2],
        [3, 3],
        [5, 2]
    ]) {
        for (const rational of [false, true]) {
            const surface = createSurface(uDegree, vDegree, rational)
            withBsplineSurfaceEvaluationContext(surface, () => {
                for (const u of [-0.71, -0.7, -0.13, 0, 0.35, 0.42, 1.3, 1.31]) {
                    for (const v of [-0.31, -0.3, 0, 0.27, 0.71, 0.81, 1.7, 1.71]) {
                        const options = { clampUv: false, derivativePoint: true }
                        const expected = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, [u, v], 2, options).point
                        const actual = CachedSurfaceEvaluation.evaluateCachedPoint(surface, [u, v], options)
                        assert.deepEqual(actual, expected, `degree ${uDegree}/${vDegree}, rational ${rational}, UV ${u}/${v}`)
                        actual.fill(123)
                        assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(surface, [u, v], options), expected)
                    }
                }
            })
        }
    }
})
