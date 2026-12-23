import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { TorusSplineBounds } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'

/**
 * Creates a cubic 2D curve with a C1 interior knot for curve bounding box calculation.
 * @returns {object} Independent poles, expanded knots and trim domain.
 */
function makeCurve() {
    return {
        type: 'bspline_curve',
        degree: 3,
        domain: [-1, 2],
        knotVector: [-1, -1, -1, -1, 0.375, 0.375, 2, 2, 2, 2],
        controlPoints: [[0, -2], [4, 5], [-2, 2], [7, -4], [-3, 4], [5, 1]],
        weights: null
    }
}

test('bounds of a detached toroidal spline preserve the expected intervals and coordinate extrema', () => {
    const state = {}
    // The reference curve bounds use 20 samples up to parameter 1.72.
    // Starting at the interior C1 knot yields 19 uniform Newton intervals.
    const rational = [1, 0.75, 2, 1.2, 0.5, 1]
    const trials = [
        [0, null, -0.8, [0.59943530106179643, 3.5333086999881327, -1.5419061281133204, 2.3098309978322789]],
        [0, null, 0.375, [1.7700208262447168, 3.5333086999881327, -1.5419061281133202, 1.6848278488848432]],
        [-Math.PI * 2, null, -0.8, [-5.6837500061177897, -2.7498766071914535, -1.5419061281133204, 2.3098309978322789]],
        [-Math.PI * 2, null, 0.375, [-4.5131644809348694, -2.7498766071914535, -1.5419061281133202, 1.6848278488848432]],
        [0, rational, -0.8, [-0.38956161299314229, 3.6013678504191042, -1.4285606163564775, 1.9650497563276161]],
        [0, rational, 0.375, [1.0306122448979596, 3.6013678504191042, -1.4285606163564775, 1.0955329601668466]]
    ]
    for (const [shift, weights, first, reference] of trials) {
        const curve = makeCurve()
        curve.weights = weights
        for (const point of curve.controlPoints) {
            point[0] += shift
        }
        const bounds = TorusSplineBounds.resolve(curve, first, 1.72, state, 'placed')
        assert.deepEqual(bounds.flat(), reference)
        assert.deepEqual(bounds, TorusSplineBounds.resolve(curve, first, 1.72, null, null))
    }
})

test('private wire bounds recognize identical coefficients and read changed source copies independently', (context) => {
    const state = {}
    const curve = makeCurve()
    const initial = TorusSplineBounds.resolve(curve, -0.8, 1.72, state, 'projected')
    const expected = structuredClone(initial)
    initial[0][1] = Infinity
    const clone = structuredClone(curve)
    const evaluator = context.mock.method(BsplineCurve, 'evaluateLocalDerivatives')
    const copy = TorusSplineBounds.resolve(clone, -0.8, 1.72, state, 'projected')
    assert.equal(evaluator.mock.callCount(), 0)
    assert.deepEqual(copy, expected)
    copy[1][0] = Infinity

    // A subsequent placement and a one-bit edit invalidate the corresponding representation.
    clone.controlPoints[0][0] = -0
    TorusSplineBounds.resolve(clone, -0.8, 1.72, state, 'projected')
    assert.ok(evaluator.mock.callCount() > 0)
    clone.knotVector[4] = clone.knotVector[5] = 0.5
    clone.weights = [1, 0.75, 2, 1.2, 0.5, 1]
    clone.controlPoints[1][1] = 6
    const changed = TorusSplineBounds.resolve(clone, 0.1, 1.5, state, 'projected')
    assert.deepEqual(changed, TorusSplineBounds.resolve(clone, 0.1, 1.5, null, null))
    assert.notDeepEqual(changed, expected)
    // A separately supplied compact knot basis selects the local adaptor span at either trim end.
    const compact = { ...curve, knots: [-1, 0.375, 2], multiplicities: [4, 2, 4] }
    const calls = evaluator.mock.callCount()
    assert.deepEqual(TorusSplineBounds.resolve(compact, -1, 2, state, 'projected'), TorusSplineBounds.resolve(compact, -1, 2, null, null))
    assert.ok(evaluator.mock.callCount() > calls)
    assert.deepEqual(TorusSplineBounds.resolve(curve, -0.8, 1.72, state, 'placed'), expected)
    assert.deepEqual(TorusSplineBounds.resolve(curve, -0.8, 1.72, state, 'projected'), expected)
})
