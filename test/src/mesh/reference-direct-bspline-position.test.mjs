import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

/** Builds a synthetic surface with nonuniform interior knots and optional rational weights. */
function createSurface(uDegree, vDegree, rational) {
    const uCount = uDegree + 3
    const vCount = vDegree + 3
    const flatKnots = (degree) =>
        Array(degree + 1)
            .fill(0)
            .concat([1 / 3, 2 / 3], Array(degree + 1).fill(1))
    const surface = {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uPeriodic: false,
        vPeriodic: false,
        uKnots: [0, 1 / 3, 2 / 3, 1],
        vKnots: [0, 1 / 3, 2 / 3, 1],
        uMultiplicities: [uDegree + 1, 1, 1, uDegree + 1],
        vMultiplicities: [vDegree + 1, 1, 1, vDegree + 1],
        uKnotVector: flatKnots(uDegree),
        vKnotVector: flatKnots(vDegree),
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: uCount }, (_, u) =>
            Array.from({ length: vCount }, (_, v) => [
                u / (uCount - 1) + 0.01 * Math.sin(v),
                v / (vCount - 1) + 0.01 * Math.cos(u),
                0.1 * Math.sin(u) * Math.cos(v)
            ])
        )
    }
    if (rational) surface.weights = surface.controlPoints.map((row, u) => row.map((_, v) => 1 + ((u * 3 + v * 5) % 7) * 0.0625))
    return surface
}

test('position-only B-spline evaluation matches reference direct surface Value', async () => {
    const reference = await referencePromise
    for (const [uDegree, vDegree] of [
        [1, 3],
        [3, 1],
        [3, 3],
        [5, 4]
    ]) {
        for (const rational of [false, true]) {
            const surface = createSurface(uDegree, vDegree, rational)
            for (let index = 0; index < 16; index += 1) {
                const uv = [((index * 83) % 997) / 996, ((index * 59) % 991) / 990]
                const point = BsplineSurface.evaluatePoint(surface, uv)
                const expected = reference.TraceBSplineSurfaceNewton({ surface, point, seedUv: uv, precision: 1e-7 })
                assert.equal(expected.success, true)
                assert.deepStrictEqual(
                    AnalyticGeometry.evaluateSurfacePosition(surface, expected.solutionUv, { clampUv: false }),
                    expected.rawProjectedPoint
                )
            }
        }
    }
})

/** Builds a quadratic periodic surface with a nonperiodic transverse direction. */
function createPeriodicSurface(rational) {
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 2,
        uPeriodic: true,
        vPeriodic: false,
        uKnots: [0, 1, 2, 3],
        uMultiplicities: [1, 1, 1, 1],
        uKnotVector: [-2, -1, 0, 1, 2, 3, 4, 5],
        uDomain: [0, 3],
        vKnots: [-2, 3],
        vMultiplicities: [3, 3],
        vKnotVector: [-2, -2, -2, 3, 3, 3],
        vDomain: [-2, 3],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 1, 0],
                [0, 2, 0]
            ],
            [
                [2, 0, 1],
                [2, 1, 1],
                [2, 2, 1]
            ],
            [
                [3, 0, 0],
                [6, 1, 0],
                [1.5, 2, 0]
            ]
        ]
    }
    if (rational) surface.weights = surface.controlPoints.map((row, u) => row.map((_, v) => 1 + ((u * 3 + v * 5) % 7) * 0.0625))
    return surface
}

test('position-only periodic B-spline evaluation matches reference direct surface Value', async () => {
    const reference = await referencePromise
    for (const rational of [false, true]) {
        const surface = createPeriodicSurface(rational)
        for (let index = 0; index < 16; index += 1) {
            const uv = [(((index * 83) % 997) / 996) * 3, (((index * 59) % 991) / 990) * 5 - 2]
            const point = BsplineSurface.evaluatePoint(surface, uv)
            const expected = reference.TraceBSplineSurfaceNewton({ surface, point, seedUv: uv, precision: 1e-7 })
            assert.equal(expected.success, true)
            assert.deepStrictEqual(AnalyticGeometry.evaluateSurfacePosition(surface, expected.solutionUv, { clampUv: false }), expected.rawProjectedPoint)
        }
    }
})

test('position-only B-spline evaluation preserves reference extrapolation', async () => {
    const reference = await referencePromise
    for (const rational of [false, true]) {
        const surface = createSurface(3, 3, rational)
        for (const uv of [
            [-0.2, -0.1],
            [1.1, 1.2],
            [-0.1, 0.6],
            [0.4, 1.1]
        ]) {
            const point = BsplineSurface.evaluatePoint(surface, uv, { clampUv: false })
            const expected = reference.TraceBSplineSurfaceNewton({ surface, point, seedUv: uv, precision: 1e-7 })
            assert.equal(expected.success, true)
            assert.deepStrictEqual(AnalyticGeometry.evaluateSurfacePosition(surface, expected.solutionUv, { clampUv: false }), expected.rawProjectedPoint)
        }
    }
})

test('direct B-spline Value uses reference local rational-weight detection', async () => {
    const reference = await referencePromise
    const schemes = [
        () => 2,
        (u, v) => 1 + ((u + v) % 2) * Number.EPSILON,
        (u, v) => 1 + ((u + v) % 2) * 2 * Number.EPSILON,
        (u, v) => 1e-200 * (1 + ((u + v) % 2) * 0.25),
        (u) => 1 + u * 0.1,
        (_, v) => 1 + v * 0.1
    ]
    for (const weight of schemes) {
        const surface = createSurface(3, 3, false)
        surface.weights = surface.controlPoints.map((row, u) => row.map((_, v) => weight(u, v)))
        for (const uv of [
            [0, 0],
            [0.2, 0.8],
            [0.5, 0.5],
            [1, 1]
        ]) {
            const point = BsplineSurface.evaluatePoint(surface, uv)
            const expected = reference.TraceBSplineSurfaceNewton({ surface, point, seedUv: uv, precision: 1e-7 })
            assert.equal(expected.success, true)
            assert.deepStrictEqual(AnalyticGeometry.evaluateSurfacePosition(surface, expected.solutionUv, { clampUv: false }), expected.rawProjectedPoint)
        }
    }
})

test('position-only evaluation falls back for invalid or incomplete weight grids', () => {
    for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
        const surface = createSurface(3, 3, true)
        surface.weights[0][0] = invalid
        const uv = [0.05, 0.05]
        const expected = BsplineSurface.evaluateSample(surface, uv, { clampUv: false }).position
        assert.deepStrictEqual(AnalyticGeometry.evaluateSurfacePosition(surface, uv, { clampUv: false }), expected)
    }
})

/** Builds a periodic surface whose periodic degree equals its pole count. */
function createHighDegreePeriodicSurface(degree, rational) {
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: degree,
        uPeriodic: false,
        vPeriodic: true,
        uKnots: [0, 1],
        uMultiplicities: [3, 3],
        uKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: [0, 1],
        vKnots: [0, 1],
        vMultiplicities: [degree, degree],
        vKnotVector: [-1, ...Array(degree).fill(0), ...Array(degree).fill(1), 2],
        vDomain: [0, 1],
        controlPoints: Array.from({ length: 3 }, (_, u) =>
            Array.from({ length: degree }, (_, v) => [
                Math.cos((v * 2 * Math.PI) / degree) * (1 + 0.1 * u),
                Math.sin((v * 2 * Math.PI) / degree) * (1 + 0.1 * u),
                u / 2
            ])
        )
    }
    if (rational) surface.weights = surface.controlPoints.map((row, u) => row.map((_, v) => 1 + ((u * 3 + v * 5) % 7) * 0.0625))
    return surface
}

test('position-only evaluation keeps reference periodic degrees at the pole-count boundary', async () => {
    const reference = await referencePromise
    for (const degree of [2, 3, 7, 13, 20]) {
        for (const rational of [false, true]) {
            const surface = createHighDegreePeriodicSurface(degree, rational)
            for (const uv of [
                [0, 0],
                [1, 1],
                [0.5, -Number.EPSILON],
                [0.2, 0.8]
            ]) {
                const point = BsplineSurface.evaluatePoint(surface, uv, { clampUv: false })
                const expected = reference.TraceBSplineSurfaceNewton({ surface, point, seedUv: uv, precision: 1e-7 })
                assert.equal(expected.success, true)
                assert.deepStrictEqual(
                    AnalyticGeometry.evaluateSurfacePosition(surface, expected.solutionUv, { clampUv: false }),
                    expected.rawProjectedPoint
                )
            }
        }
    }
})

test('direct B-spline Value follows reference repeated-knot intervals', async () => {
    const reference = await referencePromise
    for (const degree of [2, 4, 8]) {
        for (const multiplicity of [1, degree]) {
            const surface = createSurface(degree, 2, false)
            surface.vKnots = [0, 1]
            surface.vMultiplicities = [3, 3]
            surface.vKnotVector = [0, 0, 0, 1, 1, 1]
            surface.uKnots = [0, 0.3, 0.7, 1]
            surface.uMultiplicities = [degree + 1, multiplicity, degree, degree + 1]
            surface.uKnotVector = surface.uKnots.flatMap((knot, index) => Array(surface.uMultiplicities[index]).fill(knot))
            const count = surface.uKnotVector.length - degree - 1
            surface.controlPoints = Array.from({ length: count }, (_, u) =>
                Array.from({ length: 3 }, (_, v) => [u / (count - 1), v / 2, 0.1 * Math.sin(u) * Math.cos(v)])
            )
            for (const u of [0.3 - 1e-14, 0.3, 0.3 + 1e-14, 0.7, 1]) {
                const uv = [u, 0.37]
                const point = BsplineSurface.evaluatePoint(surface, uv, { clampUv: false })
                const expected = reference.TraceBSplineSurfaceNewton({ surface, point, seedUv: uv, precision: 1e-7 })
                assert.equal(expected.success, true)
                assert.deepStrictEqual(
                    AnalyticGeometry.evaluateSurfacePosition(surface, expected.solutionUv, { clampUv: false }),
                    expected.rawProjectedPoint
                )
            }
        }
    }
})
