import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { AnalyticPcurveProjection } from '../../../src/mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

import {
    BsplineSurfaceEvaluationContext,
    resolveBsplineSurfaceEvaluationContext,
    withBsplineSurfaceEvaluationContext
} from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/**
 * Creates one small non-periodic surface descriptor for context tests.
 *
 * @returns {object} Synthetic degree-one surface.
 */
function createSurface() {
    return {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uPeriodic: false,
        vPeriodic: false,
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 0],
                [1, 1, 0]
            ]
        ]
    }
}

/**
 * Creates a quadratic surface with four control points and two spans per axis.
 *
 * @returns {object} Synthetic multi-span surface.
 */
function createQuadraticSurface() {
    return {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uPeriodic: false,
        vPeriodic: false,
        uKnotVector: [0, 0, 0, 0.5, 1, 1, 1],
        vKnotVector: [0, 0, 0, 0.5, 1, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: 4 }, (_, row) =>
            Array.from({ length: 4 }, (_, column) => [row * 1.25, column * 0.75, row * column * 0.125 + row * row * 0.01])
        )
    }
}

/**
 * Creates one complete single-span surface with deterministic high-degree controls.
 *
 * @param {number} uDegree U-axis degree.
 * @param {number} vDegree V-axis degree.
 * @param {boolean} [weighted=false] Whether to attach non-uniform weights.
 * @returns {object} Synthetic complete B-spline surface.
 */
function createHighDegreeSurface(uDegree, vDegree, weighted = false) {
    const controlPoints = Array.from({ length: uDegree + 1 }, (_, row) =>
        Array.from({ length: vDegree + 1 }, (_, column) => [
            row * 1.125 + column * 0.03125,
            column * 0.875 - row * 0.0625,
            row * column * 0.015625 + row * row * 0.001953125
        ])
    )
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uPeriodic: false,
        vPeriodic: false,
        uKnotVector: [...new Array(uDegree + 1).fill(0), ...new Array(uDegree + 1).fill(1)],
        vKnotVector: [...new Array(vDegree + 1).fill(0), ...new Array(vDegree + 1).fill(1)],
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints,
        ...(weighted
            ? {
                  weights: controlPoints.map((row, rowIndex) =>
                      row.map((_, columnIndex) => 1 + ((rowIndex * 3 + columnIndex * 5) % 7) * 0.0625)
                  )
              }
            : {})
    }
}

/**
 * Wraps nested control-point arrays and counts every numeric element read.
 *
 * @param {unknown} value Value to wrap.
 * @param {{count: number}} counter Mutable read counter.
 * @returns {unknown} Recursively wrapped value.
 */
function countNumericArrayReads(value, counter) {
    if (!Array.isArray(value)) {
        return value
    }

    const entries = value.map((entry) => countNumericArrayReads(entry, counter))
    return new Proxy(entries, {
        /**
         * Counts numeric array index reads while preserving ordinary array behavior.
         *
         * @param {unknown[]} target Wrapped array.
         * @param {string|symbol} property Requested property.
         * @param {unknown} receiver Proxy receiver.
         * @returns {unknown} Requested property value.
         */
        get(target, property, receiver) {
            if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) {
                counter.count += 1
            }
            return Reflect.get(target, property, receiver)
        }
    })
}

test('resolves an explicit evaluation context before an active scope', () => {
    const surface = createSurface()
    const explicitContext = new BsplineSurfaceEvaluationContext()

    withBsplineSurfaceEvaluationContext(surface, (activeContext) => {
        assert.notStrictEqual(activeContext, explicitContext)
        assert.strictEqual(resolveBsplineSurfaceEvaluationContext(surface, { evaluationContext: explicitContext }), explicitContext)
    })
})

test('reuses one exact reference-extrema lattice and distinguishes signed zero parameters', () => {
    const context = new BsplineSurfaceEvaluationContext()
    const surfaceContext = context.resolveSurface(createSurface())
    const uParameters = [0, 0.5, 1]
    const vParameters = [-0, 1]
    let buildCount = 0

    const first = surfaceContext.resolveExtremaLattice(uParameters, vParameters, () => ({ build: ++buildCount }))
    const second = surfaceContext.resolveExtremaLattice(uParameters.slice(), vParameters.slice(), () => ({ build: ++buildCount }))

    assert.strictEqual(second, first)
    assert.equal(buildCount, 1)

    const positiveZero = surfaceContext.resolveExtremaLattice(uParameters, [0, 1], () => ({ build: ++buildCount }))
    assert.notStrictEqual(positiveZero, first)
    assert.equal(buildCount, 2)
})

test('keeps contextual point and derivative arithmetic exactly equal to context-free evaluation', () => {
    const nonRationalSurface = createSurface()
    const rationalSurface = {
        ...createSurface(),
        weights: [
            [1, 2],
            [3, 4]
        ]
    }
    const samples = [
        [0, 0],
        [0.125, 0.75],
        [0.5, 0.5],
        [1, 1]
    ]

    for (const surface of [nonRationalSurface, rationalSurface]) {
        const evaluationContext = new BsplineSurfaceEvaluationContext()
        for (const uv of samples) {
            assert.deepEqual(BsplineSurface.evaluatePoint(surface, uv, { evaluationContext }), BsplineSurface.evaluatePoint(surface, uv))
            assert.deepEqual(
                BsplineSurface.evaluateDerivativeState(surface, uv, 1, { evaluationContext }),
                BsplineSurface.evaluateDerivativeState(surface, uv, 1)
            )
        }
    }
})

test('reuses cached span polynomials without rereading the active control net', () => {
    const referenceSurface = createQuadraticSurface()
    const counter = { count: 0 }
    const monitoredSurface = {
        ...createQuadraticSurface(),
        controlPoints: countNumericArrayReads(createQuadraticSurface().controlPoints, counter)
    }
    const evaluationContext = new BsplineSurfaceEvaluationContext()
    const firstUv = [0.125, 0.2]
    const secondUv = [0.375, 0.4]

    assert.deepEqual(
        CachedSurfaceEvaluation.evaluateCachedDerivativeState(monitoredSurface, firstUv, 2, { evaluationContext }),
        CachedSurfaceEvaluation.evaluateCachedDerivativeState(referenceSurface, firstUv, 2)
    )
    const readsAfterFirstEvaluation = counter.count
    assert.ok(readsAfterFirstEvaluation > 0)
    assert.deepEqual(
        CachedSurfaceEvaluation.evaluateCachedDerivativeState(monitoredSurface, secondUv, 2, { evaluationContext }),
        CachedSurfaceEvaluation.evaluateCachedDerivativeState(referenceSurface, secondUv, 2)
    )
    assert.equal(counter.count, readsAfterFirstEvaluation)
})

test('shares one compiled active control block across contextual point and derivative kernels', () => {
    const referenceSurface = createQuadraticSurface()
    const counter = { count: 0 }
    const monitoredSurface = {
        ...createQuadraticSurface(),
        controlPoints: countNumericArrayReads(createQuadraticSurface().controlPoints, counter)
    }
    const evaluationContext = new BsplineSurfaceEvaluationContext()
    const firstUv = [0.125, 0.2]
    const secondUv = [0.375, 0.4]

    assert.deepEqual(
        BsplineSurface.evaluatePoint(monitoredSurface, firstUv, { evaluationContext }),
        BsplineSurface.evaluatePoint(referenceSurface, firstUv)
    )
    const readsAfterFirstEvaluation = counter.count
    assert.ok(readsAfterFirstEvaluation > 0)
    assert.deepEqual(
        BsplineSurface.evaluateDerivativeState(monitoredSurface, secondUv, 2, { evaluationContext }),
        BsplineSurface.evaluateDerivativeState(referenceSurface, secondUv, 2)
    )
    assert.equal(counter.count, readsAfterFirstEvaluation)
})

test('keeps one evaluation context across a complete point projection', () => {
    const referenceSurface = createQuadraticSurface()
    const counter = { count: 0 }
    const monitoredSurface = {
        ...createQuadraticSurface(),
        controlPoints: countNumericArrayReads(createQuadraticSurface().controlPoints, counter)
    }
    const point = [1.25, 1.125, 0.25]

    assert.deepEqual(BsplineSurfaceProjection.projectPointToSurface(monitoredSurface, point), BsplineSurfaceProjection.projectPointToSurface(referenceSurface, point))
    assert.ok(counter.count < 2_000, `Expected one projection scope to bound repeated control-net reads, observed ${counter.count} reads`)
})

test('closure probing accepts expanded knots with the same result as compact reference knot data', () => {
    for (const rational of [false, true]) {
        const surface = createQuadraticSurface()
        if (rational) {
            surface.weights = surface.controlPoints.map((row, u) => row.map((_, v) => 1 + (u * 4 + v) * 0.075))
        }
        const compactSurface = {
            ...surface,
            uKnots: [0, 0.5, 1],
            vKnots: [0, 0.5, 1],
            uMultiplicities: [3, 1, 3],
            vMultiplicities: [3, 1, 3]
        }
        const point = [1.25, 1.125, 0.25]
        assert.deepEqual(BsplineSurfaceProjection.projectPointToSurface(surface, point), BsplineSurfaceProjection.projectPointToSurface(compactSurface, point))
    }
})

test('preserves cached polynomial boundary, rational, periodic, and degenerate results', () => {
    const quadraticSurface = createQuadraticSurface()
    const rationalSurface = {
        ...createSurface(),
        weights: [
            [1, 2],
            [3, 4]
        ]
    }
    const periodicSurface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 1,
        uPeriodic: true,
        vPeriodic: false,
        uKnotVector: [-2, -1, 0, 1, 2, 3, 4, 5],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 4],
        vDomain: [0, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 1],
                [1, 1, 1]
            ],
            [
                [2, 0, 0],
                [2, 1, 0]
            ]
        ]
    }
    const degenerateSurface = {
        ...createSurface(),
        uKnotVector: [0, 0, 0, 0]
    }

    for (const [surface, uv, derivativeOrder] of [
        [quadraticSurface, [0.5, 0.5], 0],
        [quadraticSurface, [0.5, 0.5], 1],
        [quadraticSurface, [0.5, 0.5], 2],
        [rationalSurface, [0.25, 0.75], 0],
        [rationalSurface, [0.25, 0.75], 1],
        [periodicSurface, [3.5, 0.25], 2],
        [degenerateSurface, [0, 0.5], 0]
    ]) {
        const evaluationContext = new BsplineSurfaceEvaluationContext()
        assert.deepEqual(
            CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, derivativeOrder, { evaluationContext }),
            CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, derivativeOrder)
        )
    }
})

test('preserves exact cached polynomial derivative triangle values', () => {
    const surface = createQuadraticSurface()
    const uv = [0.125, 0.2]

    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, 0), {
        point: [0.5859375, 0.54, 0.04750000000000001],
        tangentU: [0, 0, 0],
        tangentV: [0, 0, 0],
        secondU: [0, 0, 0],
        crossDerivative: [0, 0, 0],
        secondV: [0, 0, 0]
    })
    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, 1), {
        point: [0.5859375, 0.54, 0.04750000000000001],
        tangentU: [4.375, 0, 0.36000000000000004],
        tangentV: [0, 2.4000000000000004, 0.18749999999999994],
        secondU: [0, 0, 0],
        crossDerivative: [0, 0, 0],
        secondV: [0, 0, 0]
    })
    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, 2), {
        point: [0.5859375, 0.54, 0.04750000000000001],
        tangentU: [4.375, 0, 0.36000000000000004],
        tangentV: [0, 2.4000000000000004, 0.18749999999999994],
        secondU: [-5, 0, -0.3200000000000002],
        crossDerivative: [0, 0, 1.4000000000000004],
        secondV: [0, -3, -0.2343750000000001]
    })

    const rationalSurface = {
        ...createSurface(),
        weights: [
            [1, 2],
            [3, 4]
        ]
    }
    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedDerivativeState(rationalSurface, [0.25, 0.75], 0), {
        point: [0.4166666666666667, 0.8333333333333334, 0],
        tangentU: [0, 0, 0],
        tangentV: [0, 0, 0],
        secondU: [0, 0, 0],
        crossDerivative: [0, 0, 0],
        secondV: [0, 0, 0]
    })
    const rationalDerivativeState = CachedSurfaceEvaluation.evaluateCachedDerivativeState(rationalSurface, [0.25, 0.75], 2)
    assert.ok(rationalDerivativeState)
    assert.deepEqual(rationalDerivativeState, {
        point: [0.41666666666666663, 0.8333333333333333, 0],
        tangentU: [1.2962962962962963, -0.074074074074074, 0],
        tangentV: [-0.07407407407407406, 0.7407407407407407, 0],
        secondU: [-2.304526748971193, 0.13168724279835378, 0],
        crossDerivative: [-0.06584362139917696, 0.2633744855967078, 0],
        secondV: [0.06584362139917693, -0.6584362139917694, 0]
    })

    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv), [0.5859375, 0.54, 0.04750000000000001])
    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(rationalSurface, [0.25, 0.75]), [0.4166666666666667, 0.8333333333333334, 0])

    const periodicSurface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 1,
        uPeriodic: true,
        vPeriodic: false,
        uKnotVector: [-2, -1, 0, 1, 2, 3, 4, 5],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 4],
        vDomain: [0, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0]
            ],
            [
                [1, 0, 1],
                [1, 1, 1]
            ],
            [
                [2, 0, 0],
                [2, 1, 0]
            ]
        ]
    }
    assert.deepEqual(CachedSurfaceEvaluation.evaluateCachedPoint(periodicSurface, [3.5, 0.25]), [1.375, 0.25, 1.125])
    assert.equal(CachedSurfaceEvaluation.evaluateCachedPoint({ ...createSurface(), uKnotVector: [0, 0, 0, 0] }, [0, 0.5]), null)
})

test('clears polynomial span entries before inserting beyond the configured bound', () => {
    const referenceSurface = createQuadraticSurface()
    const counter = { count: 0 }
    const monitoredSurface = {
        ...createQuadraticSurface(),
        controlPoints: countNumericArrayReads(createQuadraticSurface().controlPoints, counter)
    }
    const evaluationContext = new BsplineSurfaceEvaluationContext({ polynomialEntryLimit: 2 })

    for (const uv of [
        [0.125, 0.125],
        [0.625, 0.125],
        [0.125, 0.625]
    ]) {
        assert.deepEqual(
            CachedSurfaceEvaluation.evaluateCachedDerivativeState(monitoredSurface, uv, 0, { evaluationContext }),
            CachedSurfaceEvaluation.evaluateCachedDerivativeState(referenceSurface, uv, 0)
        )
    }
    const readsAfterEviction = counter.count
    assert.deepEqual(
        CachedSurfaceEvaluation.evaluateCachedDerivativeState(monitoredSurface, [0.125, 0.125], 0, { evaluationContext }),
        CachedSurfaceEvaluation.evaluateCachedDerivativeState(referenceSurface, [0.125, 0.125], 0)
    )
    assert.ok(counter.count > readsAfterEviction)
})

test('scopes one context synchronously and reuses it for a nested same-surface scope', () => {
    const surface = createSurface()
    assert.equal(resolveBsplineSurfaceEvaluationContext(surface), null)

    withBsplineSurfaceEvaluationContext(surface, (outerContext) => {
        assert.strictEqual(resolveBsplineSurfaceEvaluationContext(surface), outerContext)
        withBsplineSurfaceEvaluationContext(surface, (innerContext) => {
            assert.strictEqual(innerContext, outerContext)
            assert.strictEqual(resolveBsplineSurfaceEvaluationContext(surface), outerContext)
        })
    })

    assert.equal(resolveBsplineSurfaceEvaluationContext(surface), null)
})

test('keeps different surface scopes independent', () => {
    const firstSurface = createSurface()
    const secondSurface = createSurface()

    withBsplineSurfaceEvaluationContext(firstSurface, (firstContext) => {
        withBsplineSurfaceEvaluationContext(secondSurface, (secondContext) => {
            assert.notStrictEqual(firstContext, secondContext)
            assert.strictEqual(resolveBsplineSurfaceEvaluationContext(firstSurface), firstContext)
            assert.strictEqual(resolveBsplineSurfaceEvaluationContext(secondSurface), secondContext)
        })
    })
})

test('removes the active context when a scoped callback throws', () => {
    const surface = createSurface()

    assert.throws(
        () =>
            withBsplineSurfaceEvaluationContext(surface, () => {
                throw new Error('synthetic failure')
            }),
        /synthetic failure/
    )
    assert.equal(resolveBsplineSurfaceEvaluationContext(surface), null)
})

test('reuses active control indexes and bounds polynomial span-pair entries', () => {
    const surface = createSurface()
    const context = new BsplineSurfaceEvaluationContext({ basisEntryLimit: 4, polynomialEntryLimit: 2 })
    const surfaceContext = context.resolveSurface(surface)
    const firstIndexes = surfaceContext.resolveActiveControlIndices('u', 1)
    const firstEntry = { cache: [1] }
    const secondEntry = { cache: [2] }
    const thirdEntry = { cache: [3] }

    assert.deepEqual(firstIndexes, [0, 1])
    assert.strictEqual(surfaceContext.resolveActiveControlIndices('u', 1), firstIndexes)
    surfaceContext.setPolynomialEntry(1, 1, firstEntry)
    surfaceContext.setPolynomialEntry(1, 2, secondEntry)
    assert.strictEqual(surfaceContext.getPolynomialEntry(1, 1), firstEntry)
    surfaceContext.setPolynomialEntry(2, 1, thirdEntry)

    assert.equal(surfaceContext.getPolynomialEntry(1, 1), undefined)
    assert.equal(surfaceContext.getPolynomialEntry(1, 2), undefined)
    assert.strictEqual(surfaceContext.getPolynomialEntry(2, 1), thirdEntry)
})

test('bounds exact iso projection entries and preserves key identity and ownership', () => {
    const context = new BsplineSurfaceEvaluationContext({ isoProjectionEntryLimit: 2 })
    const firstEntry = context.resolveSurface(createSurface())
    const otherEntry = context.resolveSurface(createSurface())
    const sourceResult = { uv: [0.25, 0.75], distance: 0.125 }

    assert.equal(firstEntry.getBoundaryIsoProjection([-0, 2, 3], 0, 0, 1e-7, true), undefined)
    firstEntry.setBoundaryIsoProjection([-0, 2, 3], 0, 0, 1e-7, true, sourceResult)
    sourceResult.uv[0] = 99

    const firstResult = firstEntry.getBoundaryIsoProjection([-0, 2, 3], 0, 0, 1e-7, true)
    assert.deepEqual(firstResult, { uv: [0.25, 0.75], distance: 0.125 })
    firstResult.uv[1] = 99
    assert.deepEqual(firstEntry.getBoundaryIsoProjection([-0, 2, 3], 0, 0, 1e-7, true), {
        uv: [0.25, 0.75],
        distance: 0.125
    })
    assert.equal(firstEntry.getBoundaryIsoProjection([0, 2, 3], 0, 0, 1e-7, true), undefined)
    assert.equal(firstEntry.getBoundaryIsoProjection([-0, 2, 3], 1, 0, 1e-7, true), undefined)
    assert.equal(firstEntry.getBoundaryIsoProjection([-0, 2, 3], 0, 1, 1e-7, true), undefined)
    assert.equal(firstEntry.getBoundaryIsoProjection([-0, 2, 3], 0, 0, 2e-7, true), undefined)
    assert.equal(firstEntry.getBoundaryIsoProjection([-0, 2, 3], 0, 0, 1e-7, false), undefined)
    assert.equal(otherEntry.getBoundaryIsoProjection([-0, 2, 3], 0, 0, 1e-7, true), undefined)

    firstEntry.setBoundaryIsoProjection([1, 2, 3], 0, 1, 1e-7, true, { uv: [0.1, 0.2], distance: 0.5 })
    firstEntry.setBoundaryIsoProjection([4, 5, 6], 1, 0, 1e-6, false, { uv: [0.3, 0.4], distance: 0.75 })
    assert.equal(firstEntry.getBoundaryIsoProjection([-0, 2, 3], 0, 0, 1e-7, true), undefined)
    assert.equal(firstEntry.getBoundaryIsoProjection([1, 2, 3], 0, 1, 1e-7, true), undefined)
    assert.deepEqual(firstEntry.getBoundaryIsoProjection([4, 5, 6], 1, 0, 1e-6, false), {
        uv: [0.3, 0.4],
        distance: 0.75
    })
})

test('bounds read-only iso sample batches by exact fixed parameter and projection branch', () => {
    const context = new BsplineSurfaceEvaluationContext({ polynomialEntryLimit: 2 })
    const firstEntry = context.resolveSurface(createSurface())
    const otherEntry = context.resolveSurface(createSurface())
    const lowerU = { fixedState: { span: 1 }, isoCurve: { degree: 1 }, variableBounds: [-1, 2], sampleCount: 24, points: [[0, 0, 0]] }
    const replacement = { fixedState: { span: 2 }, isoCurve: { degree: 2 }, variableBounds: [-2, 3], sampleCount: 32, points: [[1, 1, 1]] }

    assert.equal(firstEntry.getIsoSampleBatch(0, -0, 1e-7, true), undefined)
    firstEntry.setIsoSampleBatch(0, -0, 1e-7, true, lowerU)
    assert.strictEqual(firstEntry.getIsoSampleBatch(0, -0, 1e-7, true), lowerU)
    assert.equal(firstEntry.getIsoSampleBatch(0, 0, 1e-7, true), undefined)
    assert.equal(firstEntry.getIsoSampleBatch(1, -0, 1e-7, true), undefined)
    assert.equal(firstEntry.getIsoSampleBatch(0, -0, 2e-7, true), undefined)
    assert.equal(firstEntry.getIsoSampleBatch(0, -0, 1e-7, false), undefined)
    assert.equal(otherEntry.getIsoSampleBatch(0, -0, 1e-7, true), undefined)

    firstEntry.setIsoSampleBatch(0, -0, 2e-7, true, replacement)
    assert.equal(firstEntry.getIsoSampleBatch(0, -0, 1e-7, true), undefined)
    assert.strictEqual(firstEntry.getIsoSampleBatch(0, -0, 2e-7, true), replacement)
    firstEntry.setIsoSampleBatch(0, 1, 1e-7, false, lowerU)
    firstEntry.setIsoSampleBatch(1, 2, 1e-7, false, replacement)
    assert.equal(firstEntry.getIsoSampleBatch(0, -0, 2e-7, true), undefined)
    assert.equal(firstEntry.getIsoSampleBatch(0, 1, 1e-7, false), undefined)
    assert.strictEqual(firstEntry.getIsoSampleBatch(1, 2, 1e-7, false), replacement)
    firstEntry.clearIsoSampleBatches()
    assert.equal(firstEntry.getIsoSampleBatch(1, 2, 1e-7, false), undefined)
})

test('a missing control row contributes neither coordinates nor rational weight', () => {
    const surface = createSurface()
    surface.controlPoints[0] = undefined
    assert.deepEqual(BsplineSurface.evaluatePoint(surface, [0.25, 0.5]), [0.25, 0.125, 0])

    surface.weights = [[1, 1], [2]]
    assert.deepEqual(BsplineSurface.evaluatePoint(surface, [0.25, 0.5]), [1, 1 / 3, 0])
})

test('memoizes complete control blocks and preserves incomplete point arithmetic', () => {
    const completeSurface = createQuadraticSurface()
    const completeContext = new BsplineSurfaceEvaluationContext({ polynomialEntryLimit: 4 })
    const completeEntry = completeContext.resolveSurface(completeSurface)
    const firstBlock = completeEntry.resolveActiveControlBlock(2, 2)
    const secondBlock = completeEntry.resolveActiveControlBlock(3, 3)

    assert.equal(firstBlock.complete, true)
    assert.equal(secondBlock.complete, true)
    assert.strictEqual(completeEntry.resolveActiveControlBlock(3, 3), secondBlock)
    assert.strictEqual(completeEntry.resolveActiveControlBlock(2, 2), firstBlock)
    completeEntry.clearActiveControlBlocks()
    assert.notStrictEqual(completeEntry.resolveActiveControlBlock(2, 2), firstBlock)

    const incompleteSurface = createSurface()
    incompleteSurface.controlPoints[0][1] = undefined
    const incompleteRationalSurface = createSurface()
    incompleteRationalSurface.controlPoints[0][1] = undefined
    incompleteRationalSurface.weights = [
        [1, 2],
        [3, 4]
    ]

    for (const surface of [incompleteSurface, incompleteRationalSurface]) {
        const evaluationContext = new BsplineSurfaceEvaluationContext()
        const surfaceEntry = evaluationContext.resolveSurface(surface)
        assert.equal(surfaceEntry.resolveActiveControlBlock(1, 1).complete, false)
        for (const uv of [
            [0, 0],
            [0.25, 0.75],
            [1, 1]
        ]) {
            const actual = BsplineSurface.evaluatePoint(surface, uv, { evaluationContext })
            const expected = BsplineSurface.evaluatePoint(surface, uv)
            assert.equal(actual.length, expected.length)
            for (let axis = 0; axis < expected.length; axis += 1) {
                assert.equal(Object.is(actual[axis], expected[axis]), true, `${surface.weights ? 'rational' : 'plain'} ${uv} axis ${axis}`)
            }
        }
    }
})

test('caches exact default point projections without aliasing callers', () => {
    const surface = createSurface()
    const otherSurface = createSurface()
    const context = new BsplineSurfaceEvaluationContext({ basisEntryLimit: 2 })
    const entry = context.resolveSurface(surface)
    const otherEntry = context.resolveSurface(otherSurface)
    const negativeZeroPoint = [-0, 1, 2]
    const positiveZeroPoint = [0, 1, 2]
    const negativeZeroUv = [0.25, 0.75]
    const positiveZeroUv = [0.5, 0.5]

    entry.setPointProjection(negativeZeroPoint, negativeZeroUv)
    negativeZeroUv[0] = 99
    entry.setPointProjection(positiveZeroPoint, positiveZeroUv)
    assert.deepEqual(entry.getPointProjection(negativeZeroPoint), [0.25, 0.75])
    assert.deepEqual(entry.getPointProjection(positiveZeroPoint), positiveZeroUv)
    assert.equal(entry.pointProjectionCacheSize, 2)
    assert.equal(otherEntry.getPointProjection(negativeZeroPoint), undefined)

    entry.setPointProjection([3, 4, 5], [0.1, 0.2])
    assert.equal(entry.getPointProjection(negativeZeroPoint), undefined)
    assert.equal(entry.getPointProjection(positiveZeroPoint), undefined)
    assert.deepEqual(entry.getPointProjection([3, 4, 5]), [0.1, 0.2])
    assert.equal(entry.pointProjectionCacheSize, 1)
    entry.setPointProjection([NaN, 4, 5], [0.3, 0.4])
    assert.equal(entry.pointProjectionCacheSize, 1)

    withBsplineSurfaceEvaluationContext(surface, (activeContext) => {
        const activeEntry = activeContext.resolveSurface(surface)
        const point = [0.25, 0.75, 0]
        const firstUv = BsplineSurfaceProjection.projectPointToSurface(surface, point)
        const secondUv = BsplineSurfaceProjection.projectPointToSurface(surface, point)
        assert.deepEqual(secondUv, firstUv)
        assert.notStrictEqual(secondUv, firstUv)
        firstUv[0] = 99
        assert.deepEqual(BsplineSurfaceProjection.projectPointToSurface(surface, point), secondUv)
        assert.equal(activeEntry.pointProjectionCacheSize, 1)

        BsplineSurfaceProjection.projectPointToSurface(surface, [0.5, 0.5, 0], [0.5, 0.5])
        BsplineSurfaceProjection.projectPointToSurface(surface, [0.75, 0.25, 0], null, { allowOutOfBounds: false })
        assert.equal(activeEntry.pointProjectionCacheSize, 1)
    })
})

test('reuses one exact rectangular projection grid inside a surface operation scope', () => {
    const surface = createSurface()
    const entry = new BsplineSurfaceEvaluationContext().resolveSurface(surface)
    let buildCount = 0
    const buildGrid = () => ({ id: ++buildCount })

    const first = entry.resolvePointProjectionCoarseGrid(0, 1, 6, 0, 1, 12, buildGrid)
    const second = entry.resolvePointProjectionCoarseGrid(0, 1, 6, 0, 1, 12, buildGrid)
    const changed = entry.resolvePointProjectionCoarseGrid(0, 1, 7, 0, 1, 12, buildGrid)

    assert.strictEqual(second, first)
    assert.notStrictEqual(changed, first)
    assert.equal(buildCount, 2)
})

test('reuses isolated basis evaluation workspaces per surface axis and entry', () => {
    const firstSurface = {
        ...createQuadraticSurface(),
        uDegree: 5,
        vDegree: 7
    }
    const secondSurface = {
        ...createQuadraticSurface(),
        uDegree: 5,
        vDegree: 7
    }
    const context = new BsplineSurfaceEvaluationContext()
    const firstEntry = context.resolveSurface(firstSurface)
    const secondEntry = context.resolveSurface(secondSurface)
    const firstUWorkspace = firstEntry.resolveBasisEvaluationWorkspace('u')
    const firstVWorkspace = firstEntry.resolveBasisEvaluationWorkspace('v')

    assert.strictEqual(firstEntry.resolveBasisEvaluationWorkspace('u'), firstUWorkspace)
    assert.strictEqual(firstEntry.resolveBasisEvaluationWorkspace('v'), firstVWorkspace)
    assert.notStrictEqual(firstUWorkspace, firstVWorkspace)
    assert.notStrictEqual(secondEntry.resolveBasisEvaluationWorkspace('u'), firstUWorkspace)
    assert.equal(firstUWorkspace.degree, 5)
    assert.equal(firstVWorkspace.degree, 7)
})

test('reuses and clears derivative accumulation scratch per surface entry and order pair', () => {
    const context = new BsplineSurfaceEvaluationContext()
    const firstEntry = context.resolveSurface(createQuadraticSurface())
    const otherEntry = context.resolveSurface(createQuadraticSurface())
    const first = firstEntry.resolveDerivativeSumWorkspace(2, 1)

    assert.equal(first.length, 24)
    first.fill(7)
    assert.strictEqual(firstEntry.resolveDerivativeSumWorkspace(2, 1), first)
    assert.deepEqual(first, new Array(24).fill(0))
    assert.notStrictEqual(firstEntry.resolveDerivativeSumWorkspace(1, 2), first)
    assert.notStrictEqual(otherEntry.resolveDerivativeSumWorkspace(2, 1), first)
})

test('complete high-degree control blocks preserve exact plain and weighted point arithmetic', () => {
    const surfaces = [
        createHighDegreeSurface(5, 11),
        createHighDegreeSurface(5, 5),
        createHighDegreeSurface(5, 1),
        createHighDegreeSurface(1, 8),
        createHighDegreeSurface(5, 11, true)
    ]
    const parameters = [
        [0, 0],
        [0.125, 0.875],
        [0.5, 0.5],
        [1, 1]
    ]

    for (const surface of surfaces) {
        const evaluationContext = new BsplineSurfaceEvaluationContext()
        for (const uv of parameters) {
            const expected = BsplineSurface.evaluatePoint(surface, uv)
            let previous = null
            for (let repeat = 0; repeat < 4; repeat += 1) {
                const actual = BsplineSurface.evaluatePoint(surface, uv, { evaluationContext })
                assert.equal(actual.length, expected.length)
                assert.notStrictEqual(actual, previous)
                for (let axis = 0; axis < expected.length; axis += 1) {
                    assert.equal(
                        Object.is(actual[axis], expected[axis]),
                        true,
                        `${surface.uDegree}x${surface.vDegree} ${surface.weights ? 'weighted' : 'plain'} ${uv} repeat ${repeat} axis ${axis}`
                    )
                }
                if (previous) {
                    previous[0] = 99
                }
                previous = actual
            }
        }
    }
})

for (const lengthUnitScale of [1, 1 / 25.4]) {
    test(`keeps a single working-surface evaluation scope throughout a projected walk at scale ${lengthUnitScale}`, () => {
        const surface = createSurface()
        const curve = {
            type: 'bspline_curve',
            degree: 2,
            controlPoints: [
                [0.1, 0.2, 0.01],
                [0.4, 0.8, 0.02],
                [0.9, 0.7, 0.01]
            ],
            knotVector: [0, 0, 0, 1, 1, 1],
            domain: [0, 1],
            weights: null
        }
        const contextsBySurface = new Map()
        const original = BsplineSurfaceEvaluationContext.prototype.resolveSurface
        // Observe evaluator lifecycle without changing its entries or numeric results.
        BsplineSurfaceEvaluationContext.prototype.resolveSurface = function (workingSurface) {
            let contexts = contextsBySurface.get(workingSurface)
            if (!contexts) contextsBySurface.set(workingSurface, (contexts = new Set()))
            contexts.add(this)
            return original.call(this, workingSurface)
        }
        try {
            const samples = BsplinePcurveWalk.sampleExactProjectedPcurveUvs(curve, surface, { lengthUnitScale })
            assert.ok(samples.length > 4)
            assert.ok(contextsBySurface.size > 0)
            for (const contexts of contextsBySurface.values()) assert.equal(contexts.size, 1)
        } finally {
            BsplineSurfaceEvaluationContext.prototype.resolveSurface = original
        }
    })
}

for (const lengthUnitScale of [1, 1 / 25.4]) {
    test(`retains one evaluator for analytic line fitting and approximation projections at scale ${lengthUnitScale}`, () => {
        const surface = createSurface()
        const edge = {
            start: [0.1, 0.2, 0.01],
            end: [0.9, 0.7, 0.01],
            curveMatchesEdgeOrientation: true,
            curve: {
                name: 'LINE',
                linkedArgs: [
                    '',
                    { name: 'CARTESIAN_POINT', linkedArgs: ['', [0.1, 0.2, 0.01]] },
                    {
                        name: 'VECTOR',
                        linkedArgs: ['', { name: 'DIRECTION', linkedArgs: ['', [0.8, 0.5, 0]] }, 1]
                    }
                ]
            }
        }
        const settings = { modelPrecision: 1e-7, repairPrecision: 1e-7 }
        const contextsBySurface = new Map()
        const original = BsplineSurfaceEvaluationContext.prototype.resolveSurface
        // Observe scope ownership while retaining the real evaluator and projection arithmetic.
        BsplineSurfaceEvaluationContext.prototype.resolveSurface = function (workingSurface) {
            let contexts = contextsBySurface.get(workingSurface)
            if (!contexts) contextsBySurface.set(workingSurface, (contexts = new Set()))
            contexts.add(this)
            return original.call(this, workingSurface)
        }
        try {
            const samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, { ...settings, lengthUnitScale }, [
                edge.start,
                edge.end
            ])
            assert.equal(samples.length, 2)
            assert.ok(contextsBySurface.size > 0)
            for (const contexts of contextsBySurface.values()) assert.equal(contexts.size, 1)
        } finally {
            BsplineSurfaceEvaluationContext.prototype.resolveSurface = original
        }
    })
}

test('surface point evaluations preserve arithmetic modes and independent output arrays', () => {
    const surface = createHighDegreeSurface(5, 3, true)
    const uvs = [
        [0.371, 0.412],
        [0.371 + Number.EPSILON, 0.412],
        [-0.031, 1.017]
    ]
    const expected = [false, true].map((derivativePoint) =>
        uvs.map((uv) => CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, { derivativePoint, clampUv: false }))
    )
    withBsplineSurfaceEvaluationContext(surface, () => {
        for (const derivativePoint of [false, true, false, true]) {
            for (const [index, uv] of uvs.entries()) {
                const actual = CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, { derivativePoint, clampUv: false })
                assert.deepEqual(actual, expected[Number(derivativePoint)][index])
                actual.fill(1234)
                assert.deepEqual(
                    CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, { derivativePoint, clampUv: false }),
                    expected[Number(derivativePoint)][index]
                )
            }
        }
    })
})
