import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print() {},
    printErr() {}
})

/** Builds a periodic uniform axis or a clamped axis with a repeated interior knot. */
function createAxis(degree, periodic, knots = periodic ? [-1, 0, 1, 2, 3] : [-1, -0.22, 0.318, 3]) {
    const multiplicities = periodic ? knots.map(() => 1) : [degree + 1, 1, Math.min(degree, 2), degree + 1]
    const flat = knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot))
    const knotVector = periodic
        ? [
              ...Array.from({ length: degree }, (_, i) => knots[0] - degree + i),
              ...flat,
              ...Array.from({ length: degree }, (_, i) => knots.at(-1) + i + 1)
          ]
        : flat
    return { knots, multiplicities, knotVector, poleCount: periodic ? knots.length - 1 : flat.length - degree - 1 }
}

/** Builds two independent knot axes and weights that vary along both directions. */
function createSurface(uDegree, vDegree, uPeriodic, rational, uKnots, vKnots) {
    const u = createAxis(uDegree, uPeriodic, uKnots)
    const v = createAxis(vDegree, false, vKnots)
    const controlPoints = Array.from({ length: u.poleCount }, (_, i) =>
        Array.from({ length: v.poleCount }, (_, j) => [0.3 * i + 0.2 * j, 0.23 * j - 1.1 * i, Math.sin(i - j)])
    )
    return {
        type: 'bspline_surface',
        uDegree,
        vDegree,
        uPeriodic,
        vPeriodic: false,
        uKnots: u.knots,
        vKnots: v.knots,
        uMultiplicities: u.multiplicities,
        vMultiplicities: v.multiplicities,
        uKnotVector: u.knotVector,
        vKnotVector: v.knotVector,
        uDomain: [u.knots[0], u.knots.at(-1)],
        vDomain: [v.knots[0], v.knots.at(-1)],
        controlPoints,
        ...(rational ? { weights: controlPoints.map((row, i) => row.map((_, j) => 0.4 + 0.11 * ((1 + 5 * i + 2 * j) % 9))) } : {})
    }
}

/** Compares all Cartesian partials and signed zeros against a single reference adaptor's evaluation walk. */
function assertReferenceDerivatives(reference, surface, uvs) {
    const secondOrderTrace = reference.TraceBSplineSurfaceNewton({
        surface,
        point: [0, 0, 0],
        seedUv: [0, 0],
        precision: 1e-7,
        traceAdaptorDerivatives: true,
        uvs
    })
    assert.equal(secondOrderTrace.success, true)
    withBsplineSurfaceEvaluationContext(surface, () => {
        for (const [index, uv] of uvs.entries()) {
            const expected = secondOrderTrace.evaluations[index]
            const actual = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, 2)
            const { uDegree, vDegree, uPeriodic, uKnots, vKnots } = surface
            const message = JSON.stringify({ uDegree, vDegree, uPeriodic, uKnots, vKnots, rational: !!surface.weights, uv })
            assert.deepStrictEqual(actual, expected, message)
            const first = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, 1)
            assert.deepStrictEqual(first, { ...expected, secondU: [0, 0, 0], secondV: [0, 0, 0], crossDerivative: [0, 0, 0] }, message)
        }
    })
}

test('cached surface derivatives follow reference polynomial storage order in both axis directions', async () => {
    const reference = await referencePromise
    for (const [uDegree, vDegree] of [
        [1, 2],
        [2, 3],
        [3, 2],
        [4, 1],
        [3, 3]
    ]) {
        for (const rational of [false, true]) {
            for (const periodic of [false, true]) {
                const surface = createSurface(uDegree, vDegree, periodic, rational)
                const uvs = Array.from({ length: 23 }, (_, i) => [
                    -1 + ((((i * 13) % 23) + 0.1) / 23) * 4,
                    -1 + ((((i * 5) % 23) + 0.7) / 23) * 4
                ])
                assertReferenceDerivatives(reference, surface, uvs)
            }
        }
    }
})

test('valid narrow surface spans use the reference interval normalization in each parameter direction', async () => {
    const reference = await referencePromise
    for (const width of [1e-15, 1e-16, 1e-30]) {
        const knots = [0, width, 0.318, 3]
        for (const rational of [false, true]) {
            for (const narrowU of [false, true]) {
                const surface = createSurface(2, 3, false, rational, narrowU ? knots : undefined, narrowU ? undefined : knots)
                const uvs = [0.25, 0.73].map((fraction) => (narrowU ? [width * fraction, -0.1] : [-0.1, width * fraction]))
                assertReferenceDerivatives(reference, surface, uvs)
            }
        }
    }
})
