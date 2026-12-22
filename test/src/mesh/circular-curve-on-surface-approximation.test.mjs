import { CircularArcApproximation } from '../../../src/mesh/sampler/torus/trimmed-faces/circular-curve-on-surface-approximation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


test('quasi-angular circular conversion produces a rational arc of degree six', () => {
    const firstParameter = 0.4718471641570168
    const lastParameter = 1.5707963267948963
    const conversion = CircularArcApproximation.buildQuasiAngularCircularArcBspline(firstParameter, lastParameter)

    assert.equal(conversion.degree, 6)
    assert.deepEqual(conversion.knots, [firstParameter, lastParameter])
    assert.deepEqual(conversion.multiplicities, [7, 7])
    assert.equal(conversion.controlPoints.length, 7)

    const referenceWeights = [
        1.0152272005297869, 1.0049725458749013, 0.9989869008235913, 0.9970134011866927, 0.9989869008235925, 1.004972545874901,
        1.0152272005297869
    ]
    assert.deepEqual(conversion.weights, referenceWeights)

    const firstPoint = conversion.controlPoints[0]
    const lastPoint = conversion.controlPoints.at(-1)
    assert.ok(Math.abs(firstPoint[0] - Math.cos(firstParameter)) < 1e-14)
    assert.ok(Math.abs(firstPoint[1] - Math.sin(firstParameter)) < 1e-14)
    assert.ok(Math.abs(lastPoint[0] - Math.cos(lastParameter)) < 1e-14)
    assert.ok(Math.abs(lastPoint[1] - Math.sin(lastParameter)) < 1e-14)
})

/**
 * Evaluates one planar Bezier curve.
 *
 * @param {number[][]} controlPoints Planar Bezier control points.
 * @param {number} parameter Normalized Bezier parameter.
 * @returns {number[]} Evaluated point.
 */
function evaluateBezier(controlPoints, parameter) {
    const work = controlPoints.map((point) => [...point])
    for (let level = 1; level < controlPoints.length; level += 1) {
        for (let index = 0; index < controlPoints.length - level; index += 1) {
            work[index] = [
                work[index][0] * (1 - parameter) + work[index + 1][0] * parameter,
                work[index][1] * (1 - parameter) + work[index + 1][1] * parameter
            ]
        }
    }
    return work[0]
}

test('reference C1 circular approximation satisfies its absolute Jacobi error bound', () => {
    const radius = 5.842
    const approximation = CircularArcApproximation.approximateCircularArcAsC1Bezier(0, Math.PI, radius, 1e-5)

    assert.equal(approximation.degree, 8)
    assert.ok(Math.hypot(approximation.controlPoints[0][0] - 1, approximation.controlPoints[0][1]) <= 1e-14)
    assert.ok(Math.abs(approximation.controlPoints[1][0] - 1) <= 1e-14)
    assert.ok(Math.abs(approximation.controlPoints[1][1] - Math.PI / 8) <= 1e-14)
    assert.ok(Math.abs(approximation.controlPoints.at(-2)[0] + 1) <= 1e-14)
    assert.ok(Math.abs(approximation.controlPoints.at(-2)[1] - Math.PI / 8) <= 1e-14)
    assert.ok(Math.abs(approximation.controlPoints.at(-1)[0] + 1) <= 1e-14)
    assert.ok(Math.abs(approximation.controlPoints.at(-1)[1]) <= 1e-14)

    let maximumError = 0
    for (let index = 0; index <= 2048; index += 1) {
        const parameter = index / 2048
        const point = evaluateBezier(approximation.controlPoints, parameter)
        const angle = Math.PI * parameter
        maximumError = Math.max(maximumError, radius * Math.hypot(point[0] - Math.cos(angle), point[1] - Math.sin(angle)))
    }
    assert.ok(maximumError <= 1e-5)
})

test('reference C1 circular approximation remains generic for rotated partial arcs', () => {
    const firstParameter = -0.7
    const lastParameter = 1.9
    const approximation = CircularArcApproximation.approximateCircularArcAsC1Bezier(firstParameter, lastParameter, 12, 1e-5)

    assert.ok(approximation.degree >= 3 && approximation.degree <= 14)
    assert.ok(
        Math.hypot(
            approximation.controlPoints[0][0] - Math.cos(firstParameter),
            approximation.controlPoints[0][1] - Math.sin(firstParameter)
        ) <= 1e-14
    )
    assert.ok(
        Math.hypot(
            approximation.controlPoints.at(-1)[0] - Math.cos(lastParameter),
            approximation.controlPoints.at(-1)[1] - Math.sin(lastParameter)
        ) <= 1e-14
    )

    let maximumError = 0
    for (let index = 0; index <= 2048; index += 1) {
        const parameter = index / 2048
        const point = evaluateBezier(approximation.controlPoints, parameter)
        const angle = firstParameter + (lastParameter - firstParameter) * parameter
        maximumError = Math.max(maximumError, 12 * Math.hypot(point[0] - Math.cos(angle), point[1] - Math.sin(angle)))
    }
    assert.ok(maximumError <= 1e-5)
})

test('cached circular approximations do not share mutable control points with callers', () => {
    const first = CircularArcApproximation.approximateCircularArcAsC1Bezier(0, Math.PI, 5.842, 1e-5)
    const originalCoordinate = first.controlPoints[0][0]
    first.controlPoints[0][0] = 12345

    const second = CircularArcApproximation.approximateCircularArcAsC1Bezier(0, Math.PI, 5.842, 1e-5)

    assert.equal(second.controlPoints[0][0], originalCoordinate)
})
