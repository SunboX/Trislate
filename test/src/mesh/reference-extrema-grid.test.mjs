import { SurfaceExtremaGrid } from '../../../src/brep/surfaces/bspline/extrema/extrema-grid.mjs'
import { CachedSurfaceEvaluation } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { BsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { evaluateBsplineSurfaceGrid } from '../../../src/brep/surfaces/bspline/evaluation/surface-grid-evaluation.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Evaluates a plane whose parameter axes are its Cartesian X and Y axes. */
function plane(uv) {
    return [uv[0], uv[1], 0]
}

/** Samples the reference owner scan on one code-owned planar parameter grid. */
function seeds(target, context = null, gridValue = plane, value = plane, maxima = false, trace = false) {
    return SurfaceExtremaGrid.collectSeeds({}, target, [-1, 0, 1], [-1, 0, 1], context, gridValue, value, maxima, trace)
}

test('reference extrema grid retains face, border and shared-node owners, including distance ties', () => {
    for (const [target, expectedUv, expectedType, expectedOwner] of [
        [[-0.4, 0.3, 2], [-0.4, 0.3], 'face', [1, 2]],
        [[0, 0, 2], [0, 0], 'node', [2, 2]],
        [[-2, 0.3, 1], [-1, 0.3], 'v_edge', [1, 2]],
        [[0.3, -2, 1], [0.3, -1], 'u_edge', [2, 1]],
        [[3, 3, 1], [1, 1], 'node', [3, 3]]
    ]) {
        const actual = seeds(target)
        assert.equal(actual.length, 1)
        assert.deepEqual([actual[0].u, actual[0].v], expectedUv)
        assert.equal(actual[0].type, expectedType)
        assert.deepEqual([actual[0].uIndex, actual[0].vIndex], expectedOwner)
    }
    // Surface distance search retains all four equally distant corner maxima in U/V order.
    assert.deepEqual(
        seeds([0, 0, 2], null, plane, plane, true).map(({ u, v }) => [u, v]),
        [
            [0, 0],
            [-1, -1],
            [-1, 1],
            [1, -1],
            [1, 1]
        ]
    )
})

test('extrema workspace reuses grid values while updating every target distance and detaching results', () => {
    const entry = new BsplineSurfaceEvaluationContext().resolveSurface({})
    let gridCalls = 0
    /** Counts the point-independent surface evaluations. */
    const evaluateGrid = (uv) => {
        gridCalls += 1
        return plane(uv)
    }
    const first = seeds([-0.4, 0.3, 2], entry, evaluateGrid, plane, true, true)
    const snapshot = structuredClone(first)
    assert.equal(gridCalls, 9)
    assert.deepEqual(seeds([3, 3, 1], entry, evaluateGrid), seeds([3, 3, 1]))
    assert.deepEqual(seeds([-0.4, 0.3, 2], entry, evaluateGrid, plane, true, true), snapshot)
    assert.equal(gridCalls, 9)
    assert.deepEqual(first, snapshot)
    first[0].point.fill(999)
    first[0].debugEdges.lowerUEdge.fill(999)
    assert.deepEqual(seeds([-0.4, 0.3, 2], entry, evaluateGrid, plane, true, true), snapshot)
})

test('rectangular extrema lattices retain the reference owner indices when the target moves between borders', () => {
    const u = [-2, -0.5, 0.5, 1.5]
    const v = [-1, 0, 1]
    const context = new BsplineSurfaceEvaluationContext().resolveSurface({})
    for (const [target, type, uIndex, vIndex] of [
        [[0.25, 0.25, 1], 'face', 2, 2],
        [[-3, -0.25, 1], 'v_edge', 1, 1],
        [[2, 0.25, 1], 'v_edge', 4, 2],
        [[0.25, -2, 1], 'u_edge', 2, 1],
        [[1, 2, 1], 'u_edge', 3, 3],
        [[-0.5, 0, 1], 'node', 2, 2]
    ]) {
        const result = SurfaceExtremaGrid.collectSeeds({}, target, u, v, context, plane, plane, false, false)
        assert.deepEqual(result.map((seed) => [seed.type, seed.uIndex, seed.vIndex]), [[type, uIndex, vIndex]])
        const point = [Math.max(u[0], Math.min(u.at(-1), target[0])), Math.max(v[0], Math.min(v.at(-1), target[1])), 0]
        assert.deepEqual(result[0].point, point)
    }
})

test('nested extrema projections cannot overwrite the outer workspace', () => {
    const entry = new BsplineSurfaceEvaluationContext().resolveSurface({})
    let nested = false
    /** Nests one independent target solve during an outer edge probe. */
    const evaluate = (uv) => {
        if (!nested) {
            nested = true
            assert.deepEqual(seeds([3, 3, 1], entry), seeds([3, 3, 1]))
        }
        return plane(uv)
    }
    assert.deepEqual(seeds([-0.4, 0.3, 2], entry, plane, evaluate), seeds([-0.4, 0.3, 2]))
    assert.equal(nested, true)
})

test('extrema grid evaluates incident edge projections in the same order as the reference surface adaptor', async () => {
    const trace = []
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print(line) { if (line.startsWith('EXTREMA_GRID|') || line.startsWith('EXTREMA_EDGE|')) trace.push(line) },
        printErr() {}
    })
    const knots = [0, 1]
    const surface = {
        type: 'bspline_surface', uDegree: 2, vDegree: 2, uKnots: knots, vKnots: knots,
        uMultiplicities: [3, 3], vMultiplicities: [3, 3], uKnotVector: [0, 0, 0, 1, 1, 1], vKnotVector: [0, 0, 0, 1, 1, 1],
        uDomain: knots, vDomain: knots,
        controlPoints: Array.from({ length: 3 }, (_, u) => Array.from({ length: 3 }, (_, v) => [u / 2, v / 2, 0.03 * (u + v) * (u - v)]))
    }
    for (const weights of [null, [[1, 1.25, 1], [1.3, 1, 1.6], [1, 1.25, 1]]]) {
        const support = weights ? { ...surface, weights } : surface
        const target = [0.58, 0.53, 0.12]
        trace.length = 0
        assert.equal(reference.TraceBSplineSurfaceNewton({
            surface: support, point: target, seedUv: [0.5, 0.5], precision: 1e-7, traceValueOfUv: true, traceSteps: true
        }).success, true)
        const header = Object.fromEntries(trace[0].split('|').slice(1).map((field) => field.split('=')))
        const [uParameters, vParameters] = ['u', 'v'].map((axis) =>
            BsplineSurfaceExtrema.buildExtremaAxisParameters(knots, 2, header[`${axis}Bounds`].split(',').map(Number), Number(header[`${axis}Samples`]))
        )
        const referenceEdges = trace.filter((line) => line.startsWith('EXTREMA_EDGE|')).map((line) => line.split('|uv=')[1].split(',').map(Number))
        assert.ok(referenceEdges.length > 0)
        const evaluations = []
        const value = (uv) => CachedSurfaceEvaluation.evaluateCachedPoint(support, uv, { clampUv: false })
        SurfaceExtremaGrid.collectSeeds(support, target, uParameters, vParameters, null, value, (uv) => {
            evaluations.push(uv)
            return value(uv)
        }, false, false, (u, v) => evaluateBsplineSurfaceGrid(support, u, v))
        assert.deepEqual(evaluations.slice(0, referenceEdges.length), referenceEdges)
    }
})

test('unordered squared distances fail the reference eight-neighbor maximum test', () => {
    const sampled = seeds([0, 0, 0], null, ([u, v]) => [NaN, u, v], plane, true)
    assert.ok(sampled.every((seed) => seed.type !== 'node'))
})

test('equal minima on opposite sides of a fold precede the node maxima in grid order', () => {
    const u = [-2, -1, 0, 1, 2]
    const v = [-1, 0, 1, 2]
    const context = new BsplineSurfaceEvaluationContext().resolveSurface({})
    /**
     * Maps each side of the fold onto the same Cartesian half-plane.
     * @param {number[]} uv Parameters on the two-sheeted surface.
     * @returns {number[]} Cartesian coordinates on the plane.
     */
    const folded = ([u, v]) => [Math.abs(u), v, 0]
    for (const [target, expected] of [
        [[0.5, 0.5, 1], [['face', -0.5, 0.5], ['face', 0.5, 0.5]]],
        [[-1, 0.5, 1], [['v_edge', 0, 0.5]]],
        [[3, 3, 1], [['node', -2, 2], ['node', 2, 2]]]
    ]) {
        const minima = SurfaceExtremaGrid.collectSeeds({}, target, u, v, context, folded, folded, false, true)
        assert.deepEqual(minima.map((seed) => [seed.type, seed.u, seed.v]), expected)
        const both = SurfaceExtremaGrid.collectSeeds({}, target, u, v, context, folded, folded, true, true)
        assert.deepEqual(both.slice(0, minima.length), minima)
        assert.ok(both.length > minima.length)
    }
})
