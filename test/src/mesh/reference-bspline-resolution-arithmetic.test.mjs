import { PeriodicBsplineTransfer } from '../../../src/brep/surfaces/bspline/domain/surface-periodic-transfer.mjs'
import { BsplineSurfaceResolution } from '../../../src/mesh/sampler/bspline/grids/surface-resolution.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { BsplineProjectionResolution } from '../../../src/brep/surfaces/bspline/projection/surface-projection-resolution.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Creates a code-owned tensor net with independent rational and placement variations. */
function surfaceNet(degree, rational, scale, translated, swap) {
    const controlPoints = Array.from({ length: degree + 1 }, (_, u) =>
        Array.from({ length: degree + 1 }, (_, v) =>
            [1.7 * u + 0.13 * v, 2.3 * v - 0.07 * u, 0.19 * u * v + 0.31 * u].map(
                (value, axis) => value * scale + (translated ? [7.1, -4.3, 2.9][axis] * scale : 0)
            )
        )
    )
    const weights = rational ? controlPoints.map((row, u) => row.map((unused, v) => 0.7 + 0.17 * u + 0.09 * v + 0.03 * u * v)) : null
    const surface = {
        type: 'bspline_surface',
        uDegree: degree,
        vDegree: degree,
        uKnots: [-0.3, 1.7],
        vKnots: [0.2, 2.9],
        uMultiplicities: [degree + 1, degree + 1],
        vMultiplicities: [degree + 1, degree + 1],
        controlPoints: swap ? controlPoints[0].map((unused, index) => controlPoints.map((row) => row[index])) : controlPoints,
        ...(weights ? { weights: swap ? weights[0].map((unused, index) => weights.map((row) => row[index])) : weights } : {})
    }
    for (const axis of ['u', 'v']) {
        surface[`${axis}KnotVector`] = surface[`${axis}Knots`].flatMap((value) => new Array(degree + 1).fill(value))
        surface[`${axis}Domain`] = surface[`${axis}Knots`].slice()
    }
    return surface
}

test('B-spline parameter resolution retains the reference cached reciprocal and multiplication order', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print: () => {},
        printErr: () => {}
    })
    for (const degree of [1, 2, 3]) {
        for (const rational of [false, true]) {
            for (const scale of [0.1, 1, 3, 25.4]) {
                for (const translated of [false, true]) {
                    for (const swap of [false, true]) {
                        const surface = surfaceNet(degree, rational, scale, translated, swap)
                        for (const precision of [1, 1e-7, 0.0254, 0.00317]) {
                            const expected = reference.TraceBSplineSurfaceNewton({
                                surface,
                                point: [0, 0, 0],
                                seedUv: [0, 0],
                                precision,
                                traceResolution: true
                            })
                            assert.equal(expected.success, true)
                            assert.deepEqual(BsplineSurfaceResolution.resolveSurfaceResolutions(surface, precision), [
                                expected.uResolution,
                                expected.vResolution
                            ])
                            for (const axis of [0, 1]) {
                                assert.equal(
                                    BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, precision),
                                    expected[axis === 0 ? 'uResolution' : 'vResolution'],
                                    JSON.stringify({ degree, rational, scale, translated, swap, precision, axis })
                                )
                            }
                        }
                    }
                }
            }
        }
    }
})

test('rational resolution neighborhoods include the lower degree-plus-one pole on larger nets', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const [uDegree, vDegree, uCount, vCount] of [
        [2, 2, 5, 4],
        [3, 3, 6, 7],
        [2, 3, 6, 5]
    ]) {
        const surface = {
            type: 'bspline_surface',
            uDegree,
            vDegree,
            controlPoints: Array.from({ length: uCount }, (_, u) =>
                Array.from({ length: vCount }, (_, v) => [
                    0.001 * (u * 1.7 + v * 0.13),
                    0.001 * (v * 2.3 - u * 0.07),
                    0.001 * (u * v * 0.19 + u * 0.31)
                ])
            ),
            weights: Array.from({ length: uCount }, (_, u) =>
                Array.from({ length: vCount }, (_, v) => 0.73 + 0.09 * Math.sin(u * 1.1 + v * 0.7))
            )
        }
        for (const [axis, degree, count] of [
            ['u', uDegree, uCount],
            ['v', vDegree, vCount]
        ]) {
            const spans = count - degree
            surface[`${axis}Knots`] = Array.from({ length: spans + 1 }, (_, i) => i / spans)
            surface[`${axis}Multiplicities`] = surface[`${axis}Knots`].map((_, i) => (i === 0 || i === spans ? degree + 1 : 1))
            surface[`${axis}KnotVector`] = surface[`${axis}Knots`].flatMap((knot, i) =>
                new Array(surface[`${axis}Multiplicities`][i]).fill(knot)
            )
            surface[`${axis}Domain`] = [0, 1]
        }
        const expected = reference.TraceBSplineSurfaceNewton({
            surface,
            point: [0, 0, 0],
            seedUv: [0, 0],
            precision: 1e-9,
            traceResolution: true
        })
        assert.equal(expected.success, true)
        assert.deepEqual(BsplineSurfaceResolution.resolveSurfaceResolutions(surface, 1e-9), [expected.uResolution, expected.vResolution])
        assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 0, 1e-9), expected.uResolution)
        assert.equal(BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, 1, 1e-9), expected.vResolution)
    }
})

/** Creates a generic mixed-periodicity surface with independent weight variations. */
function periodicResolutionNet(periodicU, periodicV, degree, scale, rational) {
    const surface = { type: 'bspline_surface', uDegree: degree, vDegree: degree, uPeriodic: periodicU, vPeriodic: periodicV }
    for (const [axis, periodic] of [
        ['u', periodicU],
        ['v', periodicV]
    ]) {
        const count = periodic ? degree + 3 : degree + 2
        surface[`${axis}Knots`] = periodic ? Array.from({ length: count + 1 }, (_, index) => index / (count - 1)) : [0, 0.37, 1]
        surface[`${axis}Multiplicities`] = periodic ? Array(count + 1).fill(1) : [degree + 1, 1, degree + 1]
        surface[`${axis}KnotVector`] = periodic
            ? PeriodicBsplineTransfer.buildPeriodicBsplineKnotVector(surface[`${axis}Knots`], surface[`${axis}Multiplicities`], degree)
            : surface[`${axis}Knots`].flatMap((knot, index) => Array(surface[`${axis}Multiplicities`][index]).fill(knot))
        surface[`${axis}Domain`] = [0, surface[`${axis}Knots`].at(-1)]
    }
    const uCount = periodicU ? degree + 3 : degree + 2
    const vCount = periodicV ? degree + 3 : degree + 2
    surface.controlPoints = Array.from({ length: uCount }, (_, u) =>
        Array.from({ length: vCount }, (_, v) => [
            scale * (1.7 * u + 0.13 * v),
            scale * (2.3 * v - 0.07 * u),
            scale * (0.19 * u * v + 0.31 * u)
        ])
    )
    if (rational !== 'none')
        surface.weights = surface.controlPoints.map((row, u) =>
            row.map(
                (_, v) =>
                    0.73 +
                    (rational === 'u' || rational === 'both' ? 0.03 * u : 0) +
                    (rational === 'v' || rational === 'both' ? 0.07 * v : 0)
            )
        )
    return surface
}

test('periodic resolution wraps the reference extended knot sequence in both resolution paths', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const periodicU of [false, true])
        for (const periodicV of [false, true])
            for (const rational of ['none', 'u', 'v', 'both']) {
                for (const degree of [1, 2, 3])
                    for (const scale of [0.1, 1, 3])
                        for (const precision of [1, 1e-7, 0.0254, 0.00317]) {
                            const surface = periodicResolutionNet(periodicU, periodicV, degree, scale, rational)
                            const expected = reference.TraceBSplineSurfaceNewton({
                                surface,
                                point: [0, 0, 0],
                                seedUv: [0, 0],
                                precision,
                                traceResolution: true
                            })
                            assert.equal(expected.success, true)
                            assert.deepEqual(BsplineSurfaceResolution.resolveSurfaceResolutions(surface, precision), [
                                expected.uResolution,
                                expected.vResolution
                            ])
                            assert.deepEqual(
                                [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, precision)),
                                [expected.uResolution, expected.vResolution]
                            )
                            assert.deepEqual(BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(surface, [0, 0], precision), [
                                expected.uResolution,
                                expected.vResolution
                            ])
                        }
            }
})

test('degenerate surface resolution returns zero for both reference axes', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const constant of ['u', 'v', 'both']) {
        const surface = periodicResolutionNet(false, false, 1, 1, 'none')
        surface.controlPoints = surface.controlPoints.map((row, u) =>
            row.map((point, v) => [constant === 'u' || constant === 'both' ? 0 : u, constant === 'v' || constant === 'both' ? 0 : v, 0])
        )
        const precision = 1e-7
        const expected = reference.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision, traceResolution: true })
        assert.equal(expected.success, true)
        assert.deepEqual(BsplineSurfaceResolution.resolveSurfaceResolutions(surface, precision), [expected.uResolution, expected.vResolution])
        assert.deepEqual(
            [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, precision)),
            [expected.uResolution, expected.vResolution]
        )
    }
})

/** Returns the next positive binary64 value by a chosen number of representable steps. */
function stepPositiveFloat(value, steps) {
    const view = new DataView(new ArrayBuffer(8))
    view.setFloat64(0, value)
    view.setBigUint64(0, view.getBigUint64(0) + BigInt(steps))
    return view.getFloat64(0)
}

test('rational classification follows reference weight epsilon at binary64 boundaries', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const weight of [0.1, 0.7, 1, 1.9, 3, 1e-5, 1e5])
        for (const delta of [0, 1, 2, 3, 4, 8])
            for (const direction of ['u', 'v', 'both']) {
                const surface = periodicResolutionNet(false, false, 2, 1, 'none')
                surface.weights = surface.controlPoints.map((row, u) =>
                    row.map((_, v) => stepPositiveFloat(weight, (direction === 'u' ? u : direction === 'v' ? v : u + v) * delta))
                )
                for (const precision of [1, 1e-7, 0.0254]) {
                    const expected = reference.TraceBSplineSurfaceNewton({
                        surface,
                        point: [0, 0, 0],
                        seedUv: [0, 0],
                        precision,
                        traceResolution: true
                    })
                    assert.equal(expected.success, true)
                    assert.deepEqual(BsplineSurfaceResolution.resolveSurfaceResolutions(surface, precision), [
                        expected.uResolution,
                        expected.vResolution
                    ])
                    assert.deepEqual(
                        [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, precision)),
                        [expected.uResolution, expected.vResolution]
                    )
                    assert.deepEqual(BsplineProjectionResolution.resolveSurfaceCurveProjectionTolerance(surface, [0, 0], precision), [
                        expected.uResolution,
                        expected.vResolution
                    ])
                }
            }
})

test('projection resolution observes edits to foreign surface geometry', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const surface = periodicResolutionNet(false, false, 1, 1, 'none')
    const before = [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, 1))
    surface.controlPoints[1][0][0] += 100
    const expected = reference.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision: 1, traceResolution: true })
    assert.equal(expected.success, true)
    const after = [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, 1))
    assert.notDeepEqual(after, before)
    assert.deepEqual(after, [expected.uResolution, expected.vResolution])
})

test('surface resolution keeps positive sub-attounit knot intervals', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    for (const knot of [1e-12, 1e-16, 1e-18, 1e-19, 1e-20]) {
        const surface = {
            type: 'bspline_surface',
            uDegree: 1,
            vDegree: 1,
            uKnots: [0, knot],
            vKnots: [0, 1],
            uMultiplicities: [2, 2],
            vMultiplicities: [2, 2],
            uKnotVector: [0, 0, knot, knot],
            vKnotVector: [0, 0, 1, 1],
            uDomain: [0, knot],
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
        const precision = 1e-7
        const expected = reference.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision, traceResolution: true })
        assert.equal(expected.success, true)
        assert.deepEqual(BsplineSurfaceResolution.resolveSurfaceResolutions(surface, precision), [expected.uResolution, expected.vResolution])
        assert.deepEqual(
            [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, precision)),
            [expected.uResolution, expected.vResolution]
        )
    }
})

test('projection resolution expires its STEP geometry cache when the operation ends', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const entity = { linkedArgs: retainLinkedStepArguments([]) }
    let owned
    StepGeometryScope.withScope(() => {
        owned = StepGeometryScope.resolveDescriptor('surface', entity, () => periodicResolutionNet(false, false, 1, 1, 'none'))
        const first = [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(owned, axis, 1))
        assert.deepEqual(
            [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(owned, axis, 1)),
            first
        )
    })
    owned.controlPoints[1][0][0] += 100
    const expected = reference.TraceBSplineSurfaceNewton({
        surface: owned,
        point: [0, 0, 0],
        seedUv: [0, 0],
        precision: 1,
        traceResolution: true
    })
    assert.equal(expected.success, true)
    assert.deepEqual(
        [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(owned, axis, 1)),
        [expected.uResolution, expected.vResolution]
    )
})

test('working projection geometry respects unit scales and later descriptor mutations', () => {
    const curve = {
        type: 'bspline_curve',
        controlPoints: [
            [1, 2, 3],
            [4, 5, 6]
        ]
    }
    const external = surfaceNet(1, false, 1, false, false)
    const sourcePoint = external.controlPoints[1][1].slice()
    const scaled = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, external, { lengthUnitScale: 3 })
    assert.deepEqual(
        scaled.surface.controlPoints[1][1],
        sourcePoint.map((value) => value * 3)
    )
    external.controlPoints[1][1][0] += 2
    assert.equal(
        BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, external, { lengthUnitScale: 3 }).surface.controlPoints[1][1][0],
        external.controlPoints[1][1][0] * 3
    )

    const entity = { linkedArgs: retainLinkedStepArguments([]) }
    let owned
    StepGeometryScope.withScope(() => {
        owned = StepGeometryScope.resolveDescriptor('surface', entity, () => surfaceNet(1, false, 1, false, false))
        for (const factor of [3, 2, 3]) {
            const working = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, owned, { lengthUnitScale: factor })
            assert.deepEqual(
                working.surface.controlPoints[1][1],
                owned.controlPoints[1][1].map((value) => value * factor)
            )
        }
    })
    owned.controlPoints[1][1][0] += 2
    assert.equal(
        BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, owned, { lengthUnitScale: 3 }).surface.controlPoints[1][1][0],
        owned.controlPoints[1][1][0] * 3
    )
})

test('projection-scoped resolution is refreshed after a foreign surface changes', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const surface = surfaceNet(2, false, 1, false, false)
    withBsplineSurfaceEvaluationContext(surface, () => {
        const initial = [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, 1))
        assert.deepEqual(
            [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, 1)),
            initial
        )
    })
    surface.controlPoints[1][0][0] += 50
    const expected = reference.TraceBSplineSurfaceNewton({ surface, point: [0, 0, 0], seedUv: [0, 0], precision: 1, traceResolution: true })
    assert.equal(expected.success, true)
    assert.deepEqual(
        [0, 1].map((axis) => BsplineProjectionResolution.resolveSurfaceAxisResolution(surface, axis, 1)),
        [expected.uResolution, expected.vResolution]
    )
})
