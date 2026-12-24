import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { AnalyticSurfaceSample } from '../../../src/brep/surfaces/analytic/evaluation/surface-sample.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { BsplineSurfaceProjection } from '../../../src/brep/surfaces/bspline/projection/surface-projection.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

/**
 * Creates one quadratic multi-span surface for exact Newton projection locks.
 *
 * @param {boolean} [rational=false] Whether to attach non-uniform weights.
 * @returns {object} Synthetic B-spline surface descriptor.
 */
function createQuadraticProjectionSurface(rational = false) {
    const surface = {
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
    if (rational) {
        surface.weights = Array.from({ length: 4 }, (_, row) => Array.from({ length: 4 }, (_, column) => 1 + (row * 4 + column) * 0.075))
    }
    return surface
}

/**
 * Asserts that two scalar values match within one small tolerance.
 *
 * @param {number} actual Current value.
 * @param {number} expected Expected value.
 * @param {number} tolerance Allowed absolute delta.
 * @param {string} label Assertion label.
 * @returns {void}
 */
function assertApproximatelyEqual(actual, expected, tolerance, label) {
    assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected}, received ${actual}, tolerance ${tolerance}`)
}

test('STEP axis placement normalizes the axes into an orthonormal frame in the prescribed order', () => {
    const placement = {
        linkedArgs: [
            '',
            { linkedArgs: ['', [4.52148447528229, 0.358980012232959, 2.10830671159073]] },
            { linkedArgs: ['', [-0.975428164878129, 6.45373372021095e-17, -0.220317714136848]] },
            { linkedArgs: ['', [0.0760938354237109, -1.78169547161255e-17, -0.336895607948189]] }
        ]
    }

    assert.deepEqual(AnalyticGeometry.axisPlacementFrame(placement), {
        origin: [4.52148447528229, 0.358980012232959, 2.10830671159073],
        xAxis: [0.220317714136848, -5.1586185846447006e-17, -0.975428164878129],
        yAxis: [-7.4316886939902494e-17, -1, 3.6099899984414182e-17],
        zAxis: [-0.975428164878129, 6.45373372021095e-17, -0.220317714136848]
    })
})

test('circle evaluation uses the reference WASM trigonometric reduction', () => {
    const circle = {
        type: 'circle',
        origin: [4.52148447528229, 0.358980012232959, 2.10830671159073],
        xAxis: [0.220317714136848, -5.1586185846447006e-17, -0.975428164878129],
        yAxis: [-7.4316886939902494e-17, -1, 3.6099899984414182e-17],
        radius: 0.345382284496861
    }

    assert.deepEqual(AnalyticGeometry.evaluateCirclePoint(circle, (16 * Math.PI) / 22), [4.4716536103680067, 0.09795749773495499, 2.3289264166746242])
})

test('cylinder evaluation preserves the reference orthonormal-frame arithmetic', () => {
    const surface = {
        type: 'cylinder',
        origin: [2.523984062001, 0, 0.84],
        xAxis: [-1, 0, 0],
        yAxis: [0, -1, 0],
        zAxis: [0, 0, 1],
        radius: 0.2745809360461
    }

    const surfaceUv = [5.244616413326476, -0.04999999999999999]
    const evaluatedPosition = [2.3846468867870065, 0.2366005960333519, 0.79]

    assert.deepEqual(AnalyticGeometry.evaluateSurface(surface, surfaceUv).position, evaluatedPosition)
    assert.equal(AnalyticGeometry.projectToSurface(surface, evaluatedPosition)[0], -1.0385688938531108)
})

test('projectPointToSurface keeps torus closing-seam parameters in the reference [0, 2pi] range', () => {
    const surface = {
        type: 'torus',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        majorRadius: 1,
        minorRadius: 0.2
    }
    const surfaceUv = [Math.PI * 2 - 1e-6, Math.PI * 1.5]
    const point = AnalyticGeometry.evaluateSurface(surface, surfaceUv).position

    const projectedUv = AnalyticGeometry.projectToSurface(surface, point)

    assert.ok(projectedUv[0] > Math.PI, 'Torus seam projection should preserve the closing U branch instead of snapping to 0')
    assert.ok(projectedUv[1] > Math.PI, 'Torus seam projection should preserve the closing V branch instead of returning a negative angle')
    assertApproximatelyEqual(projectedUv[0], surfaceUv[0], 1e-9, 'Torus U seam parameter')
    assertApproximatelyEqual(projectedUv[1], surfaceUv[1], 1e-9, 'Torus V seam parameter')
})

test('projectPointToSurface projects off-surface cone points orthogonally onto the reference generatrix', () => {
    const surface = {
        type: 'cone',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        radius: 2,
        semiAngle: Math.PI / 6
    }
    const point = [3, 0, 4]
    const cosine = Math.cos(surface.semiAngle)
    const expectedAxialParameter = cosine * (Math.sin(surface.semiAngle) * (3 - surface.radius) + cosine * 4)

    const projectedUv = AnalyticGeometry.projectToSurface(surface, point)

    assertApproximatelyEqual(projectedUv[0], 0, 1e-15, 'Cone angular parameter')
    assertApproximatelyEqual(projectedUv[1], expectedAxialParameter, 1e-15, 'Cone axial parameter')
})

test('reference B-spline Newton preserves exact cached seed and fallback results', () => {
    // Captured by tracing Newton projection on a B-spline surface. The
    // distance check reuses the cached surface evaluator from the Newton iterations.
    const nonRationalSurface = createQuadraticProjectionSurface()
    const rationalSurface = createQuadraticProjectionSurface(true)
    const cases = [
        [
            nonRationalSurface,
            [1.8, 1.2, 0.25],
            [0.4, 0.45],
            {
                uv: [0.4670336856140908, 0.5394954548310882],
                residualMagnitude: 0.003443440224955896,
                distance: 0.003443440224955896,
                gap: 0.058680833540057147
            }
        ],
        [
            nonRationalSurface,
            [0, 1.1, 0],
            [0, 0.5],
            {
                uv: [0, 0.4836022205056777],
                residualMagnitude: 4.930380657631324e-32,
                distance: 4.930380657631324e-32,
                gap: 2.220446049250313e-16
            }
        ],
        [
            rationalSurface,
            [1.8, 1.2, 0.25],
            [0.4, 0.45],
            {
                uv: [0.44355962819100264, 0.533694696871391],
                residualMagnitude: 0.0034456266059891367,
                distance: 0.0034456266059891367,
                gap: 0.05869946001445956
            }
        ],
        [
            rationalSurface,
            [0, 1.1, 0],
            [0, 0.5],
            {
                uv: [-2.7737067489821e-18, 0.47540479504948696],
                residualMagnitude: 0,
                distance: 0,
                gap: 0
            }
        ]
    ]

    for (const [surface, point, seedUv, expected] of cases) {
        assert.deepEqual(
            BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(surface, point, seedUv, { snapToBounds: false }),
            expected
        )
    }

    const unsupportedCacheSurface = {
        ...createQuadraticProjectionSurface(),
        uKnotVector: [0, 0, 0, 0, 0, 0, 0]
    }
    assert.equal(
        BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(unsupportedCacheSurface, [1, 1, 0], [0.5, 0.5], {
            snapToBounds: false
        }),
        null
    )
})

test('reference B-spline Newton evaluates an unwrapped periodic continuation seed before its bounds check', () => {
    const surface = {
        ...createQuadraticProjectionSurface(),
        uPeriodic: true,
        uMultiplicities: [3, 1, 3],
        vMultiplicities: [3, 1, 3]
    }
    const point = AnalyticGeometry.evaluateSurface(surface, [0.2, 0.5]).position
    const seedUv = [2.2, 0.5]
    let trace = null

    BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeedWithNewton(surface, point, seedUv, {
        snapToBounds: false,
        onNewtonTrace: (value) => {
            trace = value
        }
    })

    assert.deepEqual(trace?.seedUv, seedUv)
})

test('reference B-spline continuation returns the global projection directly after one failed Newton attempt', () => {
    const surface = {
        ...createQuadraticProjectionSurface(),
        uPeriodic: true,
        uMultiplicities: [3, 1, 3],
        vMultiplicities: [3, 1, 3]
    }
    const point = AnalyticGeometry.evaluateSurface(surface, [0.8, 0.5]).position
    const traces = []

    const result = BsplineSurfaceProjection.refineCurveParameterToSurfaceFromSeed(surface, point, [2.2, 0.5], {
        fallbackToGlobalOnNewtonFailure: true,
        snapToBounds: false,
        onNewtonTrace: (value) => traces.push(value)
    })

    assert.equal(traces.length, 1)
    assert.ok(Math.abs(result.uv[0] - 0.8) <= 1e-9)
    assert.ok(Math.abs(result.uv[1] - 0.5) <= 1e-9)
})

test('a point on a surface of revolution leads back to itself without a repeated search of the profile', (t) => {
    const searches = t.mock.method(CurveGeometry, 'findClosestParameter')
    const random = createRandom(19)
    for (const support of ['revolved circle', 'revolved spline']) {
        const [{ surface }] = transferFaces(WireCombinations.build(support, 'patch').bytes)
        const [first, last] = CurveGeometry.domain(surface.basisCurve)
        for (let round = 0; round < 60; round += 1) {
            const uv = [2 * Math.PI * random(), first + (last - first) * random()]
            const point = AnalyticSurfaceSample.revolution(surface, ...uv).position
            searches.mock.resetCalls()
            const projected = AnalyticGeometry.projectToSurface(surface, point)
            const found = AnalyticSurfaceSample.revolution(surface, ...projected).position
            assert.ok(Math.hypot(...found.map((value, axis) => value - point[axis])) < 1e-7, `${support} ${uv}: ${projected}`)
            const profilePoints = searches.mock.calls.map(({ arguments: [, profilePoint] }) => profilePoint.join())
            assert.ok(profilePoints.length > 0)
            assert.equal(new Set(profilePoints).size, profilePoints.length, `${support} ${uv}`)
        }
    }
})
