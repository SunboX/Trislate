import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
    BsplineSurfaceEvaluationContext,
    withBsplineSurfaceEvaluationContext
} from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { createBsplineNodePositions } from '../../../src/mesh/sampler/bspline/shared-wire-healing.mjs'

const { rows } = JSON.parse(readFileSync(new URL('../helpers/reference-bspline-adaptor-span-states.json', import.meta.url), 'utf8'))

for (const polynomialEntryLimit of [1, 3, 4096]) {
    test(`scalar spline adaptor cache retains reference span history with coefficient limit ${polynomialEntryLimit}`, () => {
        for (const { surface, operations, points } of rows) {
            const context = new BsplineSurfaceEvaluationContext({ polynomialEntryLimit })
            const options = { clampUv: false, evaluationContext: context }
            for (const [index, operation] of operations.entries()) {
                const actual = operation.order
                    ? CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, operation.uv, operation.order, options).point
                    : CachedSurfaceEvaluation.evaluateCachedPoint(surface, operation.uv, options)
                assert.deepEqual(actual, points[index], JSON.stringify({ degree: [surface.uDegree, surface.vDegree], operation, index }))
            }
        }
    })
}

test('private tensor-grid polynomial evaluations do not move the scalar adaptor span', () => {
    for (const { surface, operations, points } of rows) {
        const context = new BsplineSurfaceEvaluationContext({ polynomialEntryLimit: 1 })
        const options = { clampUv: false, evaluationContext: context }
        const u = surface.uDomain[1] - (surface.uDomain[1] - surface.uDomain[0]) * 0.17
        const v = surface.vDomain[1] - (surface.vDomain[1] - surface.vDomain[0]) * 0.23
        const uSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, surface.uDegree, u)
        const vSpan = BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, surface.vDegree, v)
        for (const [index, operation] of operations.entries()) {
            // Surface grid evaluation owns its span groups. Even coefficient-cache eviction
            // must leave the separate scalar adaptor's last span unchanged.
            CachedSurfaceEvaluation.evaluateCachedPointAtSpans(surface, u, v, uSpan, vSpan, options)
            const actual = operation.order
                ? CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, operation.uv, operation.order, options).point
                : CachedSurfaceEvaluation.evaluateCachedPoint(surface, operation.uv, options)
            assert.deepEqual(actual, points[index], JSON.stringify({ degree: [surface.uDegree, surface.vDegree], operation, index }))
        }
    }
})

test('node registration retains first source and transferred XYZ while duplicate requests advance the adaptor', () => {
    const source = rows[0]
    const transferred = rows[1]
    const scale = 25.400000000000002
    const firstUv = source.operations[0].uv
    const nextUv = source.operations[1].uv
    const boundaryUv = [source.surface.uDomain[1], source.surface.vDomain[1]]
    const boundaryPoint = [3.1, -4.7, 5.3]
    withBsplineSurfaceEvaluationContext(source.surface, () => {
        const registry = createBsplineNodePositions(source.surface, scale, [{ uv: boundaryUv, position: boundaryPoint }])
        registry.register(firstUv)
        registry.register(nextUv, firstUv)
        assert.deepEqual(registry.read(firstUv), source.points[0])
        assert.deepEqual(registry.readWorking(firstUv), transferred.points[0])
        registry.register(nextUv)
        assert.deepEqual(registry.read(nextUv), source.points[1])
        assert.deepEqual(registry.readWorking(nextUv), transferred.points[1])
        registry.register(boundaryUv)
        assert.equal(registry.read(boundaryUv), boundaryPoint)
    })
})
