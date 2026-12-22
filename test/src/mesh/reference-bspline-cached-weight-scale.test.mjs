import { BsplineEvaluationTrace } from '../../../src/brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Creates a complete synthetic tensor surface with positive, nonconstant rational weights.
 * @param {number} uDegree U polynomial degree.
 * @param {number} vDegree V polynomial degree.
 * @param {number} weightScale Common positive homogeneous weight factor.
 * @returns {object} Independently owned surface and knot data.
 */
function createSurface(uDegree, vDegree, weightScale) {
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uKnots: [0, 1],
        vKnots: [0, 1],
        uMultiplicities: [uDegree + 1, uDegree + 1],
        vMultiplicities: [vDegree + 1, vDegree + 1],
        uKnotVector: [...Array(uDegree + 1).fill(0), ...Array(uDegree + 1).fill(1)],
        vKnotVector: [...Array(vDegree + 1).fill(0), ...Array(vDegree + 1).fill(1)],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: uDegree + 1 }, (_, u) =>
            Array.from({ length: vDegree + 1 }, (_, v) => [0.13 + u * 0.71, -1.7 + v * 0.43, (u - v) * 0.17 + u * v * 0.03])
        ),
        weights: Array.from({ length: uDegree + 1 }, (_, u) =>
            Array.from({ length: vDegree + 1 }, (_, v) => weightScale * (1 + u * 0.13 + v * 0.07))
        )
    }
}

test('cached rational surface points divide by reference weights across scale, degree and tensor orientation', async () => {
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const gridU = [-0, 0, 0.13, 0.31, 0.71, 1]
    const gridV = [-0, 0, 0.27, 0.83, 1]
    for (const [uDegree, vDegree] of [
        [1, 1],
        [2, 3],
        [3, 2],
        [3, 3],
        [5, 2],
        [4, 6],
        [6, 4]
    ]) {
        for (const weightScale of [1, 1e-7, 1e-12, 1e-13, 1e-100, 1e-300]) {
            const surface = createSurface(uDegree, vDegree, weightScale)
            const snapshot = structuredClone(surface)
            // The grid evaluator computes the local surface polynomial.
            // Its coordinate division has no small-denominator substitution.
            const expected = referenceBuild.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision: 1e-7, gridU, gridV })
            assert.equal(expected.success, true)
            withBsplineSurfaceEvaluationContext(surface, () => {
                for (let u = 0; u < gridU.length; u++) {
                    for (let v = 0; v < gridV.length; v++) {
                        const uv = [gridU[u], gridV[v]]
                        const point = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, { clampUv: false })
                        assert.deepEqual(point, expected.grid[u][v])
                        BsplineEvaluationTrace.withTraceContext(() => {
                            const options = { clampUv: false }
                            const packed = Float64Array.of(uv[0], uv[1], 0, 0, 0)
                            const length = CachedSurfaceEvaluation.writeCachedPoint(surface, packed, 0, options, packed, 2)
                            assert.equal(length, 3)
                            assert.deepEqual([...packed.slice(2)], expected.grid[u][v])
                            assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, options), expected.grid[u][v])
                            // Rational surface differentiation multiplies the derivative state's point by 1/W.
                            const first = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, 1, { clampUv: false })
                            const derivativePoint = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, {
                                clampUv: false,
                                derivativePoint: true
                            })
                            assert.deepEqual(derivativePoint, first.point)
                        })
                        // These unit spans have exact parameter normalization in both
                        // cache entry points, so their point-only reductions agree.
                        const state = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, 0, { clampUv: false })
                        assert.deepEqual(state.point, expected.grid[u][v])
                        point.fill(999)
                        state.point.fill(999)
                        assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, { clampUv: false }), expected.grid[u][v])
                    }
                }
            })
            assert.deepEqual(surface, snapshot)
        }
    }
})

test('packed surface point evaluation preserves signed zeros and untouched scratch for XYZ and XYZW coefficient rows', () => {
    for (const degree of [0, 1, 2, 3, 5]) {
        for (const dimension of [3, 4, 6, 8, 9, 12, 15, 16, 20]) {
            const coefficients = Array.from({ length: (degree + 1) * dimension }, (_, i) => (i % 3 ? (i - 9) / 7 : -0))
            for (const parameter of [-0, 0, -0.75, 0.125, 1]) {
                const expected = BsplineSurfacePolynomial.evaluateCachePolynomial(parameter, degree, dimension, coefficients)
                const point = new Array(dimension + 1).fill(777)
                assert.equal(BsplineSurfacePolynomial.evaluateCachePolynomialInto(parameter, degree, dimension, coefficients, point), point)
                assert.deepEqual(point, [...expected, 777])
            }
        }
    }
})

test('direct and cached B-spline evaluations preserve division by small positive weights', async () => {
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const { BsplineCurve } = await import('../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs')
    for (const degree of [1, 2, 3, 5]) {
        for (const scale of [1, 1e-7, 1e-12, 1e-13, 1e-100, 1e-300]) {
            const curve = {
                type: 'bspline_curve',
                degree,
                domain: [0, 1],
                knots: [0, 1],
                multiplicities: [degree + 1, degree + 1],
                knotVector: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)],
                controlPoints: Array.from({ length: degree + 1 }, (_, i) => [0.13 + i * 0.71, -1.7 + i * 0.43, i * i * 0.17 - i * 0.03]),
                weights: Array.from({ length: degree + 1 }, (_, i) => scale * (1 + i * 0.13))
            }
            const snapshot = structuredClone(curve)
            const parameters = [-0, 0, 0.13, 0.37, 0.71, 1]
            const expected = referenceBuild.TraceBSplineCurveProjection({ curve, point: [0.13, -1.7, 0], precision: 1e-7, parameters })
            assert.equal(expected.success, true)
            assert.equal(expected.evaluations.length, parameters.length)
            for (const row of expected.evaluations) {
                const direct = BsplineCurve.evaluateParametricPosition(curve, row.parameter)
                const adaptor = BsplineCurve.evaluateAdaptorPoint(curve, row.parameter)
                assert.deepEqual(direct, row.d0Point)
                assert.deepEqual(adaptor, row.adaptorD0Point)
                direct.fill(999)
                adaptor.fill(999)
                assert.deepEqual(BsplineCurve.evaluateParametricPosition(curve, row.parameter), row.d0Point)
                assert.deepEqual(curve, snapshot)
            }
        }
    }
})

test('rational surface tracing keeps the homogeneous point and releases the scope if the diagnostic throws', (context) => {
    const surface = createSurface(2, 3, 0.7)
    const uv = [0.25, 0.75]
    const reference = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv)
    const environment = process.env
    const failure = new Error('interrupted diagnostic')
    const logger = context.mock.method(console, 'log', () => {
        throw failure
    })
    try {
        process.env = { ...environment, DEBUG_BSPLINE_CACHE: '1', DEBUG_BSPLINE_CACHE_U: '0.25', DEBUG_BSPLINE_CACHE_V: '0.75' }
        assert.throws(
            () => BsplineEvaluationTrace.withTraceContext(() => CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv)),
            failure
        )
        const [label, payload] = logger.mock.calls[0].arguments
        assert.equal(label, 'TRACE_CACHE')
        const { evaluated } = JSON.parse(payload)
        assert.equal(evaluated.length, 4)
        assert.deepEqual(evaluated.slice(0, 3).map((value) => value / evaluated[3]), reference)
        process.env.DEBUG_BSPLINE_CACHE = '0'
        BsplineEvaluationTrace.withTraceContext(() => {
            assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv), reference)
        })
        assert.equal(logger.mock.callCount(), 1)
    } finally {
        process.env = environment
    }
})
