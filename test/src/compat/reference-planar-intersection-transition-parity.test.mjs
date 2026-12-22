import { PlanarCurveIntersections } from '../../../src/brep/intersections/curve-intersections.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


/** Builds the 2D adaptor used for a code-owned cubic B-spline. */
function createCurve(controlPoints, weights = null) {
    const curve = {
        type: 'bspline_curve',
        degree: 3,
        knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        domain: [0, 1],
        controlPoints: controlPoints.map(([x, y]) => [x, y, 0]),
        ...(weights ? { weights } : {})
    }
    return {
        ...curve,
        value: (parameter) => BsplineCurve.evaluateAdaptorPoint(curve, parameter, [0, 1]).slice(0, 2),
        derivatives: (parameter) => {
            const [point, d1, d2] = BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
                clampParameter: false,
                adaptorBounds: [0, 1]
            })
            return { point: point.slice(0, 2), d1: d1.slice(0, 2), d2: d2.slice(0, 2) }
        }
    }
}

test('retains nearby reference intersections with different touch and crossing transitions', () => {
    const first = createCurve([
        [0, 0],
        [1 / 3, 1],
        [2 / 3, 1],
        [1, 0]
    ])
    const second = createCurve([
        [0, 0.75],
        [1 / 3, 0.75],
        [2 / 3, 0.75],
        [1, 0.75]
    ])
    // 2D curve intersection returns both: the first is a touch and the second is a crossing.
    assert.deepEqual(PlanarCurveIntersections.intersect(first, [0, 1], second, [0, 1]), {
        points: [
            [0.49999999999999933, 0.49999999999999933, 1, 1],
            [0.5000000058834019, 0.5000000058834019, 1, 1]
        ],
        segments: []
    })
})

test('uses reference point-only line-search values for rational near-tangencies', () => {
    const first = createCurve(
        [
            [1.7, -2.3],
            [1.8, -1.9999999999999998],
            [1.9, -1.9999999999999998],
            [2, -2.3]
        ],
        [1, 0.7, 1.3, 1]
    )
    const second = createCurve([
        [1.71378125, -2.0918749999996997],
        [1.81209375, -2.0806249999996997],
        [1.9104062499999999, -2.0693749999996998],
        [2.00871875, -2.0581249999996998]
    ])
    // The exact reference root depends on using pcurve separation residual for the line search.
    assert.deepEqual(PlanarCurveIntersections.intersect(first, [0, 1], second, [0, 1]), {
        points: [[0.4999999900956212, 0.49999999009545565, 1, 1]],
        segments: []
    })
})
