import { StepBsplineGeometry } from '../../../src/brep/surfaces/bspline/curves/step-bspline-descriptors.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/**
 * Creates a minimal linked STEP complex curve using synthetic pole and weight data.
 * @param {number[][]} points Cartesian poles.
 * @param {number} degree Curve degree.
 * @param {number[]} weights STEP rational weight list.
 * @returns {object} Independent linked complex curve wrapper.
 */
function createEntity(points, degree, weights) {
    return {
        type: 'complex_entity',
        linkedArgs: [
            {
                name: 'B_SPLINE_CURVE',
                linkedArgs: [
                    degree,
                    points.map((point) => ({ name: 'CARTESIAN_POINT', linkedArgs: ['', point] })),
                    '.UNSPECIFIED.',
                    '.F.',
                    '.F.'
                ]
            },
            { name: 'B_SPLINE_CURVE_WITH_KNOTS', linkedArgs: [[degree + 1, degree + 1], [0, 1], '.UNSPECIFIED.'] },
            { name: 'RATIONAL_B_SPLINE_CURVE', linkedArgs: [weights] }
        ]
    }
}

test('STEP B-spline constructor retains reference absolute weight classification before evaluation', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const small = 2 ** -1022
    const parameters = [-0, 0, 0.13, 0.37, 0.71, 1]
    for (const degree of [1, 2, 3, 5]) {
        const points = Array.from({ length: degree + 1 }, (_, i) => [0.13 + i * 0.71, -1.7 + i * 0.43, i * i * 0.17 - i * 0.03])
        for (const step of [0, small / 2, small, small * 1.5, 1e-301]) {
            const weights = Array.from({ length: degree + 1 }, (_, i) => 8 * small + i * step)
            const entity = createEntity(points, degree, weights)
            const snapshot = structuredClone(entity)
            const curve = {
                degree,
                domain: [0, 1],
                knots: [0, 1],
                multiplicities: [degree + 1, degree + 1],
                controlPoints: points,
                weights
            }
            const expected = reference.TraceBSplineCurveProjection({ curve, point: points[0], precision: 1e-7, parameters })
            assert.equal(expected.success, true)
            assert.equal(expected.evaluations.length, parameters.length)
            const actual = StepBsplineGeometry.describeBsplineCurve(entity)
            assert.ok(actual)
            for (const row of expected.evaluations) {
                assert.deepEqual(BsplineCurve.evaluateParametricPosition(actual, row.parameter), row.d0Point)
                assert.deepEqual(BsplineCurve.evaluateAdaptorPoint(actual, row.parameter), row.adaptorD0Point)
            }
            assert.deepEqual(entity, snapshot)
        }
    }
})

test('invalid STEP rational weights retain reference constructor rejection', async () => {
    const reference = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({ print() {}, printErr() {} })
    const points = [
        [0, 0, 0],
        [1, 1, 0]
    ]
    for (const weights of [
        [0, 1],
        [-1, 1],
        [Number.MIN_VALUE, 1],
        [2 ** -1022, 1],
        [NaN, 1],
        [Infinity, 1],
        [],
        [1],
        new Array(2),
        Object.assign(new Array(2), { 1: 1 })
    ]) {
        const curve = { degree: 1, domain: [0, 1], knots: [0, 1], multiplicities: [2, 2], controlPoints: points, weights }
        assert.equal(reference.TraceBSplineCurveProjection({ curve, point: points[0], precision: 1e-7, parameters: [0, 1] }).success, false)
        assert.equal(StepBsplineGeometry.describeBsplineCurve(createEntity(points, 1, weights)), null)
    }
})
