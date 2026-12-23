import { BsplineEvaluationTrace } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { ReplayTriangleGeometry } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

/** Restores an environment value without converting undefined into a string. */
function restoreEnvironment(key, value) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
}

test('evaluator diagnostics follow reference synchronous session lifetime, nesting and exception cleanup', () => {
    const key = 'DEBUG_CURVE_CACHE_COEFFICIENTS'
    const previous = process.env[key]
    try {
        process.env[key] = '0'
        assert.equal(BsplineEvaluationTrace.resolveTraceFlags().curveCache, false)
        process.env[key] = '1'
        assert.equal(BsplineEvaluationTrace.resolveTraceFlags().curveCache, true, 'Standalone calls must observe changed flags')
        assert.throws(
            () =>
                BsplineEvaluationTrace.withTraceContext(() => {
                    const active = BsplineEvaluationTrace.resolveTraceFlags()
                    process.env[key] = '0'
                    assert.equal(active.curveCache, true)
                    assert.equal(BsplineEvaluationTrace.resolveTraceFlags(), active, 'Hot evaluations must reuse the established trace session')
                    BsplineEvaluationTrace.withTraceContext(() => assert.equal(BsplineEvaluationTrace.resolveTraceFlags(), active))
                    throw new Error('scope cleanup probe')
                }),
            /scope cleanup probe/
        )
        assert.equal(BsplineEvaluationTrace.resolveTraceFlags().curveCache, false)
        BsplineEvaluationTrace.withTraceContext(() => assert.equal(BsplineEvaluationTrace.resolveTraceFlags().curveCache, false))
    } finally {
        restoreEnvironment(key, previous)
    }
})

test('replay point diagnostics are scoped while standalone calls observe changed filters', () => {
    const key = 'DEBUG_REPLAY_POINT'
    const previous = process.env[key]
    try {
        process.env[key] = '0.125,0.25'
        assert.equal(ReplayTriangleGeometry.shouldDebugPoint([0.125, 0.25]), true)
        BsplineEvaluationTrace.withTraceContext(() => {
            delete process.env[key]
            assert.equal(ReplayTriangleGeometry.shouldDebugPoint([0.125, 0.25]), true)
            assert.equal(ReplayTriangleGeometry.shouldDebugPoint([0.25, 0.125]), false)
        })
        assert.equal(ReplayTriangleGeometry.shouldDebugPoint([0.125, 0.25]), false)
    } finally {
        restoreEnvironment(key, previous)
    }
})
