import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'


const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print: () => {},
    printErr: () => {}
})

for (const rational of [false, true]) {
    test(`reference local projection retains C2 interval limits for ${rational ? 'rational' : 'polynomial'} curves`, async () => {
        const reference = await referencePromise
        const curve = {
            type: 'bspline_curve',
            degree: 2,
            controlPoints: [
                [0, 0, 0],
                [0.5, 1, 0.3],
                [1, 0.2, 0.8],
                [1.5, -0.7, 0.6],
                [2, 0.3, 1.1],
                [2.5, 1.2, 0.8],
                [3, 0.1, 1.5]
            ],
            knotVector: [0, 0, 0, 1, 1, 2, 2, 3, 3, 3],
            domain: [0, 3],
            weights: rational ? [1, 0.8, 1.2, 0.9, 1.1, 0.7, 1] : null
        }
        // The target is off the curve, so curve projection must retain its distance-gated local
        // projection lifecycle rather than returning the first global extremum immediately.
        for (const parameter of [0.18, 0.54, 0.78, 0.9, 1.02, 1.38, 2.58]) {
            const point = BsplineCurve.evaluateParametricPosition(curve, parameter).map((value, axis) => value + [1e-4, -2e-4, 3e-4][axis])
            const expected = reference.TraceBSplineCurveProjection({
                curve: { ...curve, knots: [0, 1, 2, 3], multiplicities: [3, 2, 2, 3] },
                point,
                precision: 1e-7
            })
            assert.equal(expected.success, true)
            const extremum = expected.extrema
                .filter((entry) => entry.isMinimum)
                .sort((left, right) => left.distanceSquared - right.distanceSquared)[0]
            const actual = BsplineCurveProjection.resolveGeometricCurveProjection(
                curve,
                point,
                {
                    parameter: extremum.parameter,
                    point: extremum.point,
                    residual: 0,
                    distance: extremum.distanceSquared
                },
                expected.extendedBounds,
                1e-7
            )
            assert.equal(actual.parameter, expected.parameter, JSON.stringify({ rational, parameter, actual, expected }))
            assert.deepEqual(actual.point, expected.projectedPoint)
        }
    })
}

for (const rational of [false, true]) {
    test(`reference local projection extends the natural endpoint spans for ${rational ? 'rational' : 'polynomial'} curves`, async () => {
        const reference = await referencePromise
        const curve = {
            type: 'bspline_curve',
            degree: 3,
            controlPoints: [
                [0, 0, 0],
                [0.5, 1, 0],
                [1, 0.2, 0],
                [1.5, -0.7, 0],
                [2, 0.3, 0],
                [2.5, 1.2, 0],
                [3, 0.1, 0],
                [3.5, -0.6, 0]
            ],
            knots: [0, 1, 2, 3],
            multiplicities: [4, 2, 2, 4],
            knotVector: [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 3, 3],
            domain: [0, 3],
            weights: rational ? [1, 0.8, 1.2, 0.9, 1.1, 0.7, 1, 1.2] : null
        }
        for (const endpoint of curve.domain) {
            const [position, tangent] = BsplineCurve.evaluateDerivatives(curve, endpoint, 1)
            for (const offset of [0, 1e-12, 1e-9]) {
                const direction = endpoint === 0 ? -1 : 1
                const point = position.map((value, axis) => value + direction * offset * tangent[axis] + (axis === 2 ? 0.0003 : 0))
                const expected = reference.TraceBSplineCurveProjection({ curve, point, precision: 1e-7 })
                assert.equal(expected.success, true)
                const attempts = BsplineCurveProjection.resolveCurveC2ProjectionAttempts(curve, endpoint, expected.extendedBounds)
                // The B-spline continuity intervals retain the repeated interior
                // knots while extending the outer spans to the resolution-expanded adaptor ends.
                const firstBounds = endpoint === 0 ? [expected.extendedBounds[0], 1] : [2, expected.extendedBounds[1]]
                assert.deepEqual(attempts[0].bounds, firstBounds)
                const extremum = expected.extrema
                    .filter((entry) => entry.isMinimum)
                    .sort((left, right) => left.distanceSquared - right.distanceSquared)[0]
                const actual = BsplineCurveProjection.resolveGeometricCurveProjection(
                    curve,
                    point,
                    {
                        parameter: extremum.parameter,
                        point: extremum.point,
                        residual: 0,
                        distance: extremum.distanceSquared
                    },
                    expected.extendedBounds,
                    1e-7
                )
                assert.equal(actual.parameter, expected.parameter, JSON.stringify({ rational, endpoint, offset, actual, expected }))
                assert.deepEqual(actual.point, expected.projectedPoint)
            }
        }
    })
}
