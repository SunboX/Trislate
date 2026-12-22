import { BsplineSurface } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { withBsplineSurfaceEvaluationContext } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { evaluatePreparedBsplineSurfaceGridPoints } from '../../../src/brep/surfaces/bspline/evaluation/prepared-bspline-surface-grid.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const modulePath = path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/prepared-bspline-surface-grid.mjs')
const evaluationModulePath = path.join(repoRoot, 'src/brep/surfaces/bspline/evaluation/surface-evaluation.mjs')

/**
 * Creates one deterministic clamped tensor-product surface.
 *
 * @param {number} degree Shared U/V degree.
 * @param {boolean} rational Whether to include non-uniform weights.
 * @returns {object} Synthetic B-spline surface descriptor.
 */
function createClampedSurface(degree, rational) {
    const controlPointCount = degree + 2
    const knotVector = [...new Array(degree + 1).fill(0), 0.5, ...new Array(degree + 1).fill(1)]
    const controlPoints = Array.from({ length: controlPointCount }, (_, uIndex) =>
        Array.from({ length: controlPointCount }, (_, vIndex) => [
            uIndex * 0.7 + vIndex * 0.03,
            vIndex * 0.6 - uIndex * 0.02,
            uIndex * vIndex * 0.011 + uIndex * uIndex * 0.001
        ])
    )
    const surface = {
        type: 'bspline_surface',
        uDegree: degree,
        vDegree: degree,
        uPeriodic: false,
        vPeriodic: false,
        uKnotVector: knotVector.slice(),
        vKnotVector: knotVector.slice(),
        uDomain: [0, 1],
        vDomain: [0, 1],
        controlPoints
    }
    if (rational) {
        surface.weights = Array.from({ length: controlPointCount }, (_, uIndex) =>
            Array.from({ length: controlPointCount }, (_, vIndex) => 1 + ((uIndex + vIndex) % 4) * 0.125)
        )
    }
    return surface
}

/**
 * Creates one periodic-U quadratic surface.
 *
 * @returns {object} Synthetic periodic B-spline surface descriptor.
 */
function createPeriodicSurface() {
    return {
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
}

/**
 * Evaluates one parameter grid through repeated scalar calls.
 *
 * @param {object} surface B-spline surface descriptor.
 * @param {number[]} uParameters Ordered U parameters.
 * @param {number[]} vParameters Ordered V parameters.
 * @param {{clampUv?: boolean}} options Evaluation options.
 * @returns {number[][]} Flat U-outer/V-inner points.
 */
function evaluateScalarGrid(surface, uParameters, vParameters, options) {
    return withBsplineSurfaceEvaluationContext(surface, () => {
        const points = []
        for (const u of uParameters) {
            for (const v of vParameters) {
                points.push(BsplineSurface.evaluatePoint(surface, [u, v], options))
            }
        }
        return points
    })
}

/**
 * Requires every point coordinate to preserve scalar identity.
 *
 * @param {number[][]} actual Actual points.
 * @param {number[][]} expected Expected scalar points.
 * @param {string} label Diagnostic label.
 * @returns {void}
 */
function assertExactPoints(actual, expected, label) {
    assert.equal(actual.length, expected.length, `${label}: point count`)
    for (let pointIndex = 0; pointIndex < expected.length; pointIndex += 1) {
        assert.equal(actual[pointIndex].length, expected[pointIndex].length, `${label}: point ${pointIndex} coordinate count`)
        for (let axis = 0; axis < expected[pointIndex].length; axis += 1) {
            assert.equal(
                Object.is(actual[pointIndex][axis], expected[pointIndex][axis]),
                true,
                `${label}: point ${pointIndex} axis ${axis}`
            )
        }
    }
}

/**
 * Wraps one knot vector and counts numeric element reads.
 *
 * @param {number[]} values Knot values.
 * @param {{count: number}} counter Mutable read counter.
 * @returns {number[]} Monitored knot vector.
 */
function countNumericReads(values, counter) {
    return new Proxy(values.slice(), {
        /**
         * Counts numeric index reads while preserving array behavior.
         *
         * @param {number[]} target Wrapped values.
         * @param {string|symbol} property Requested property.
         * @param {unknown} receiver Proxy receiver.
         * @returns {unknown} Requested value.
         */
        get(target, property, receiver) {
            if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) {
                counter.count += 1
            }
            return Reflect.get(target, property, receiver)
        }
    })
}

/**
 * Adds monitored knot vectors to one otherwise independent surface.
 *
 * @param {object} surface Source descriptor.
 * @param {{count: number}} counter Mutable read counter.
 * @returns {object} Surface with monitored U/V knots.
 */
function monitorSurfaceKnots(surface, counter) {
    return {
        ...surface,
        uKnotVector: countNumericReads(surface.uKnotVector, counter),
        vKnotVector: countNumericReads(surface.vKnotVector, counter)
    }
}

test('prepared B-spline surface grids expose one focused evaluation entry point', async () => {
    const moduleSource = await readFile(modulePath, 'utf8').catch(() => '')

    assert.match(moduleSource, /export function evaluatePreparedBsplineSurfaceGridPoints/)
})

test('prepared B-spline surface grids preserve scalar point arithmetic and ordering exactly', () => {
    const uParameters = [-0.1, 0, 0.17, 0.5, 0.83, 1.1]
    const vParameters = [-0.2, 0.11, 0.5, 0.91, 1.2]
    for (const [degree, rational] of [
        [1, false],
        [2, true],
        [3, false],
        [5, true],
        [11, false]
    ]) {
        const scalarSurface = createClampedSurface(degree, rational)
        const preparedSurface = createClampedSurface(degree, rational)
        const expected = evaluateScalarGrid(scalarSurface, uParameters, vParameters, {})
        const actual = withBsplineSurfaceEvaluationContext(preparedSurface, () =>
            evaluatePreparedBsplineSurfaceGridPoints(preparedSurface, uParameters, vParameters)
        )
        assertExactPoints(actual, expected, `degree ${degree} rational ${rational}`)
    }

    const scalarPeriodicSurface = createPeriodicSurface()
    const preparedPeriodicSurface = createPeriodicSurface()
    const periodicUParameters = [-0.5, 0, 1.75, 4, 4.5]
    const periodicVParameters = [0, 0.25, 1]
    const expectedPeriodic = evaluateScalarGrid(scalarPeriodicSurface, periodicUParameters, periodicVParameters, { clampUv: false })
    const actualPeriodic = withBsplineSurfaceEvaluationContext(preparedPeriodicSurface, () =>
        evaluatePreparedBsplineSurfaceGridPoints(preparedPeriodicSurface, periodicUParameters, periodicVParameters, { clampUv: false })
    )
    assertExactPoints(actualPeriodic, expectedPeriodic, 'periodic surface')
})

test('prepared fixed-axis states preserve exact scalar iso points', () => {
    const variableParameters = [-0.2, 0, 0.17, 0.5, 0.83, 1, 1.2]
    for (const [degree, rational] of [
        [1, false],
        [2, true],
        [3, false],
        [5, true],
        [11, false]
    ]) {
        for (const fixedAxis of ['u', 'v']) {
            const scalarSurface = createClampedSurface(degree, rational)
            const preparedSurface = createClampedSurface(degree, rational)
            const fixedValue = 0.37
            const expected = withBsplineSurfaceEvaluationContext(scalarSurface, () =>
                variableParameters.map((variableParameter) =>
                    BsplineSurface.evaluatePoint(
                        scalarSurface,
                        fixedAxis === 'u' ? [fixedValue, variableParameter] : [variableParameter, fixedValue],
                        { clampUv: false }
                    )
                )
            )
            const actual = withBsplineSurfaceEvaluationContext(preparedSurface, () => {
                const fixedState = BsplineSurface.preparePointAxisState(preparedSurface, fixedAxis, fixedValue, { clampUv: false })
                return variableParameters.map((variableParameter) =>
                    BsplineSurface.evaluatePointFromPreparedFixedAxis(preparedSurface, fixedAxis, fixedState, variableParameter, {
                        clampUv: false
                    })
                )
            })
            assertExactPoints(actual, expected, `fixed ${fixedAxis}, degree ${degree}, rational ${rational}`)
        }
    }

    const scalarPeriodicSurface = createPeriodicSurface()
    const preparedPeriodicSurface = createPeriodicSurface()
    const expectedPeriodic = withBsplineSurfaceEvaluationContext(scalarPeriodicSurface, () =>
        variableParameters.map((u) => BsplineSurface.evaluatePoint(scalarPeriodicSurface, [u, 0.25], { clampUv: false }))
    )
    const actualPeriodic = withBsplineSurfaceEvaluationContext(preparedPeriodicSurface, () => {
        const fixedState = BsplineSurface.preparePointAxisState(preparedPeriodicSurface, 'v', 0.25, { clampUv: false })
        return variableParameters.map((u) =>
            BsplineSurface.evaluatePointFromPreparedFixedAxis(preparedPeriodicSurface, 'v', fixedState, u, { clampUv: false })
        )
    })
    assertExactPoints(actualPeriodic, expectedPeriodic, 'periodic fixed V')
})

test('default evaluation normalizes periodic axes before applying non-periodic clamping', () => {
    const surface = createPeriodicSurface()
    const wrappedNegative = BsplineSurface.evaluatePoint(surface, [-0.5, 0.25])
    const wrappedPositive = BsplineSurface.evaluatePoint(surface, [3.5, 0.25])
    const continuedPositive = BsplineSurface.evaluatePoint(surface, [4.5, 0.25])
    const principalPositive = BsplineSurface.evaluatePoint(surface, [0.5, 0.25])

    assertExactPoints([wrappedNegative], [wrappedPositive], 'negative periodic continuation')
    assertExactPoints([continuedPositive], [principalPositive], 'positive periodic continuation')

    const fixedState = BsplineSurface.preparePointAxisState(surface, 'v', 0.25)
    assertExactPoints(
        [BsplineSurface.evaluatePointFromPreparedFixedAxis(surface, 'v', fixedState, 4.5)],
        [principalPositive],
        'prepared periodic continuation'
    )
})

test('prepared fixed-axis states carry the exact variable basis cache', async () => {
    const source = await readFile(evaluationModulePath, 'utf8')
    const prepareStart = source.indexOf('static preparePointAxisState')
    const prepareEnd = source.indexOf('static evaluatePointFromPreparedAxes', prepareStart)
    const prepareSource = source.slice(prepareStart, prepareEnd)
    const fixedStart = source.indexOf('static evaluatePointFromPreparedFixedAxis')
    const fixedEnd = source.indexOf('static evaluateDerivativeState', fixedStart)
    const fixedSource = source.slice(fixedStart, fixedEnd)

    assert.match(prepareSource, /const\s+variableBasisCache\s*=/)
    assert.match(prepareSource, /variableBasisCache\s*[,}]/)
    assert.match(fixedSource, /fixedState\.variableBasisCache/)
})

test('prepared B-spline surface grids resolve each axis parameter before the Cartesian product', () => {
    const uParameters = [0.05, 0.25, 0.55, 0.95]
    const vParameters = [0.02, 0.2, 0.4, 0.7, 0.98]
    const scalarCounter = { count: 0 }
    const preparedCounter = { count: 0 }
    const scalarSurface = monitorSurfaceKnots(createClampedSurface(2, true), scalarCounter)
    const preparedSurface = monitorSurfaceKnots(createClampedSurface(2, true), preparedCounter)

    evaluateScalarGrid(scalarSurface, uParameters, vParameters, { clampUv: false })
    withBsplineSurfaceEvaluationContext(preparedSurface, () =>
        evaluatePreparedBsplineSurfaceGridPoints(preparedSurface, uParameters, vParameters, { clampUv: false })
    )

    assert.ok(preparedCounter.count < scalarCounter.count / 2, `${preparedCounter.count} !< ${scalarCounter.count} / 2`)
})
