import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepEdgeParameters } from '../../../src/brep/transfer/edge-parameter.mjs'
import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { resolveTrimmedCurveParameterRange } from '../../../src/mesh/sampler/geometry/bounds/meshing-geometry-bounding-gap.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({
    print: () => {},
    printErr: () => {}
})

for (const weights of [null, [1, 0.8, 1.2, 1]]) {
    test(`extended ${weights ? 'rational' : 'polynomial'} curves retain endpoint positions during fallback`, async () => {
        const reference = await referencePromise
        for (const scale of [1, 1 / 25.4, 7]) {
            const curve = {
                type: 'bspline_curve',
                degree: 3,
                controlPoints: [
                    [0.2, 0.7, -0.3],
                    [0.3, 1.1, 0.4],
                    [1.7, -0.6, 0.8],
                    [2.1, 0.3, 1.2]
                ].map((pole) => pole.map((value) => value * scale)),
                weights,
                knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
                domain: [0, 1]
            }
            for (const parameter of [-0.02, 1.02]) {
                const point = BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false })
                const precision = 1e-5 * scale
                const expected = reference.TraceBSplineCurveProjection({
                    curve: { ...curve, knots: [0, 1], multiplicities: [4, 4] },
                    point,
                    precision
                })
                assert.equal(expected.success, true)
                const bounds = expected.extendedBounds
                const extremum = BsplineCurveProjection.solveCurveProjectionRoot(curve, point, 0.5, bounds, precision, false, 0, bounds)
                const actual = BsplineCurveProjection.resolveGeometricCurveProjection(curve, point, extremum, bounds, precision)
                assert.equal(actual.parameter, expected.parameter)
                assert.deepEqual(actual.point, expected.projectedPoint)
                assert.equal(Math.sqrt(actual.distance), expected.distance)
                assert.equal(actual.parameter, parameter < 0 ? bounds[0] : bounds[1])
            }
        }
    })
}

for (const weights of [null, [1, 0.8, 1.3, 1]]) {
    test(`near-knot ${weights ? 'rational' : 'polynomial'} projection retains reference lattice samples before nearby roots`, async () => {
        const reference = await referencePromise
        const curve = {
            type: 'bspline_curve',
            degree: 2,
            controlPoints: [
                [0, 0, 0],
                [0.3, 1, 0.2],
                [0.8, -0.2, 0.4],
                [1, 0.5, 0.8]
            ],
            weights,
            knotVector: [0, 0, 0, 0.43, 1, 1, 1],
            domain: [0, 1]
        }
        for (const scale of [1, 1 / 25.4, 7]) {
            for (const gap of [2e-8, 2e-5]) {
                const point = BsplineCurve.evaluateParametricPosition(curve, 0.43).map((value, axis) => value + (axis === 0 ? gap / scale : 0))
                const workingCurve = {
                    ...curve,
                    controlPoints: curve.controlPoints.map((pole) => pole.map((value) => value * scale)),
                    knots: [0, 0.43, 1],
                    multiplicities: [3, 1, 3]
                }
                const workingPoint = point.map((value) => value * scale)
                const expected = reference.TraceBSplineCurveProjection({
                    curve: workingCurve,
                    point: workingPoint,
                    precision: 1e-3
                })
                assert.equal(expected.success, true)
                const actual = StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, { lengthUnitScale: scale, modelPrecision: 1e-3 / scale })
                assert.equal(actual, expected.parameter)
                assert.equal(actual === 0.43, gap < 1e-7)
                const toleranceRange = resolveTrimmedCurveParameterRange(
                    {
                        start: point,
                        end: curve.controlPoints.at(-1),
                        curveMatchesEdgeOrientation: true
                    },
                    curve,
                    { lengthUnitScale: scale, modelPrecision: 1e-3 / scale }
                )
                assert.deepEqual(toleranceRange, [expected.parameter, 1])
                const isoProjection = BsplineCurveProjection.solveCurveProjectionRoot(
                    workingCurve,
                    workingPoint,
                    0.43,
                    [0, 1],
                    1e-7,
                    false,
                    0,
                    [0, 1]
                )
                assert.ok(Math.abs(isoProjection.parameter - expected.parameter) < 1e-12)
                assert.equal(isoProjection.parameter === 0.43, gap < 1e-7)
            }
        }
    })
}

for (const weights of [null, [1, 0.8, 1.2]]) {
    test(`reference curve projection oracle accepts arbitrary 3D ${weights ? 'rational' : 'polynomial'} B-splines`, async () => {
        const reference = await referencePromise
        assert.equal(typeof reference.TraceBSplineCurveProjection, 'function')
        const curve = {
            type: 'bspline_curve',
            degree: 2,
            controlPoints: [
                [0, 0, 0],
                [0.5, 1, 0.3],
                [1, 0, 0.8]
            ],
            knotVector: [0, 0, 0, 1, 1, 1],
            domain: [0, 1],
            weights
        }
        const point = BsplineCurve.evaluateParametricPosition(curve, 0.37)
        const result = reference.TraceBSplineCurveProjection({
            sourceCurveId: 17,
            curve: { ...curve, knots: [0, 1], multiplicities: [3, 3] },
            point,
            precision: 1e-7,
            parameters: [0.2, 0.6]
        })
        assert.equal(result.success, true)
        assert.equal(result.sourceCurveId, 17)
        assert.ok(Math.abs(result.parameter - 0.37) < 1e-12)
        assert.ok(result.distance < 1e-12)
        assert.ok(result.extrema.some((extremum) => extremum.isMinimum))
        assert.equal(result.evaluations.length, 2)
        for (const evaluation of result.evaluations) {
            const expected = BsplineCurve.evaluateParametricPosition(curve, evaluation.parameter)
            assert.ok(Math.hypot(...evaluation.d0Point.map((value, axis) => value - expected[axis])) < 1e-12)
            // Direct and derivative-based evaluations can differ by one or more units in the last place.
            assert.ok(Math.hypot(...evaluation.point.map((value, axis) => value - expected[axis])) < 1e-12)
            assert.equal(evaluation.d1.length, 3)
            assert.equal(evaluation.d2.length, 3)
            assert.equal(evaluation.adaptorPoint.length, 3)
            assert.equal(evaluation.adaptorD1Point.length, 3)
            assert.equal(evaluation.adaptorD1Only.length, 3)
            assert.equal(evaluation.extremaFunctionDone, true)
            const residual = evaluation.adaptorD1Point.map((value, axis) => value - point[axis])
            const tangent = evaluation.adaptorD1Only
            const tangentMagnitude = Math.sqrt(tangent[0] * tangent[0] + tangent[1] * tangent[1] + tangent[2] * tangent[2])
            const value = (residual[0] * tangent[0] + residual[1] * tangent[1] + residual[2] * tangent[2]) / tangentMagnitude
            assert.equal(evaluation.extremaFunctionValue, value)
            assert.equal(Number.isFinite(evaluation.extremaFunctionDerivative), true)
            // Point evaluation and second derivative share adaptor coefficients but evaluate their rational
            // expressions separately, so retain the oracle's position tolerance.
            const adaptorPoint = BsplineCurve.evaluateAdaptorPoint(curve, evaluation.parameter, result.extendedBounds)
            assert.ok(Math.hypot(...evaluation.adaptorPoint.map((value, axis) => value - adaptorPoint[axis])) < 1e-12)
        }
    })
}

test('reference curve projection oracle rejects malformed external descriptors', async () => {
    const reference = await referencePromise
    assert.equal(typeof reference.TraceBSplineCurveProjection, 'function')
    assert.equal(reference.TraceBSplineCurveProjection({ curve: {}, point: [0, 0] }).success, false)
    assert.equal(
        reference.TraceBSplineCurveProjection({
            curve: {
                degree: 2,
                controlPoints: [
                    [0, 0, 0],
                    [0.5, 1, 0],
                    [1, 0, 0]
                ],
                knots: [0, 1],
                multiplicities: [3, 3],
                domain: [0, 1],
                weights: [1, -1, 1]
            },
            point: [0, 0, 0]
        }).success,
        false
    )
})
