import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { resolveBsplineSurfaceClosure } from '../../../src/brep/surfaces/bspline/domain/surface-closure.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Adds expanded evaluator knots to an arbitrary reference surface descriptor. */
function prepare(surface) {
    const result = { type: 'bspline_surface', ...surface }
    for (const axis of ['u', 'v']) {
        result[`${axis}KnotVector`] = result[`${axis}Knots`].flatMap((value, index) =>
            new Array(result[`${axis}Multiplicities`][index]).fill(value)
        )
        result[`${axis}Domain`] = [
            result[`${axis}KnotVector`][result[`${axis}Degree`]],
            result[`${axis}KnotVector`].at(-result[`${axis}Degree`] - 1)
        ]
    }
    return result
}

/** Transposes the two independent parameter directions without changing geometry. */
function transpose(surface) {
    const result = { ...surface }
    for (const key of ['Degree', 'Knots', 'Multiplicities']) {
        result[`u${key}`] = surface[`v${key}`]
        result[`v${key}`] = surface[`u${key}`]
    }
    for (const key of ['controlPoints', 'weights']) {
        if (surface[key]) result[key] = surface[key][0].map((unused, index) => surface[key].map((row) => row[index]))
    }
    return result
}

/** Creates a close, open, or folded control net with no STEP closure metadata. */
function net(gap, middle = 2) {
    return {
        uDegree: 2,
        vDegree: 2,
        uKnots: [0, 1],
        vKnots: [-2, 3],
        uMultiplicities: [3, 3],
        vMultiplicities: [3, 3],
        controlPoints: [
            [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
            [[middle, 0, 1], [middle, 1, 1], [middle, 2, 1]],
            [[gap, 0, 0], [gap * 2, 1, 0], [gap * 0.5, 2, 0]]
        ]
    }
}

test('reference geometric B-spline closure checks control nets and rational or unclamped boundary isos', async () => {
    const require = createRequire(import.meta.url)
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {}, printErr: () => {}
    })
    const cases = [
        net(0), net(4e-8), net(0.01), net(0.2), net(3, 0),
        { ...net(0.01), weights: [[1, 2, 1], [0.5, 0.8, 1.3], [1.1, 1.9, 0.7]] },
        { ...net(0.01), uKnots: [-1, 0, 1, 2], uMultiplicities: [1, 2, 2, 1] },
        { ...net(0.2), uClosed: true },
        { ...net(0.01), uDegree: 1, uMultiplicities: [2, 2], controlPoints: [net(0.01).controlPoints[0], net(0.01).controlPoints[2]] },
        { ...net(1e-8), uDegree: 1, uMultiplicities: [2, 2], controlPoints: [net(1e-8).controlPoints[0], net(1e-8).controlPoints[2]] }
    ]
    for (const original of cases) {
        for (const scale of [1, 25.4]) {
            for (const swap of [false, true]) {
                const transformed = swap ? transpose(original) : original
                const surface = prepare({
                    ...transformed,
                    controlPoints: transformed.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                })
                for (const precision of [0, 0.015 * scale, 0.05 * scale, 10 * scale]) {
                    const expected = reference.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision, traceClosure: true })
                    assert.equal(expected.success, true)
                    for (const axis of [0, 1]) {
                        const actual = resolveBsplineSurfaceClosure(surface, axis, precision)
                        assert.equal(
                            actual.closed,
                            expected[axis === 0 ? 'uClosed' : 'vClosed'],
                            JSON.stringify({ axis, precision, scale, swap, original })
                        )
                        assert.equal(actual.geometricallyClosed, expected[axis === 0 ? 'geometricUClosed' : 'geometricVClosed'])
                        const gap = expected[axis === 0 ? 'uGap' : 'vGap']
                        assert.ok(Math.abs(actual.gap - gap) <= Math.max(1, gap) * 2e-14, `${actual.gap} != ${gap}`)
                    }
                }
            }
        }
    }
})

test('reference periodic B-spline closure precedes pole-distance checks', async () => {
    const require = createRequire(import.meta.url)
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: () => {}, printErr: () => {}
    })
    const surface = prepare({ ...net(3), uPeriodic: true, uKnots: [0, 1, 2, 3], uMultiplicities: [1, 1, 1, 1] })
    surface.uDomain = [0, 3]
    const expected = reference.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision: 0, traceClosure: true })
    assert.equal(expected.success, true)
    assert.equal(expected.uClosed, true)
    assert.deepEqual(resolveBsplineSurfaceClosure(surface, 0, 0), { closed: true, geometricallyClosed: true, gap: expected.uGap })
})
