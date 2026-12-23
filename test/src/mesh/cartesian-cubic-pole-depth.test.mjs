import assert from 'node:assert/strict'
import test from 'node:test'

import { writeCartesianCubic } from '../../../src/brep/surfaces/bspline/curves/curve-cache-evaluation.mjs'

/**
 * Evaluates one cubic span with the general triangular B-spline evaluation scheme.
 * A missing, null or undefined third coordinate counts as zero, as `point[2] ?? 0` does.
 * @param {Array<Array<number|null|undefined>>} poles Control points with two or three coordinates.
 * @param {number} first Index of the first of four consecutive control points.
 * @param {number[]} knots Full flat-knot array.
 * @param {number} parameter Evaluation parameter inside the span.
 * @returns {number[]} Newly owned XYZ position.
 */
function evaluateReferenceCubic(poles, first, knots, parameter) {
    const local = []
    for (let index = 0; index < 4; index += 1) {
        const pole = poles[first + index]
        local.push([pole[0] + 0, pole[1] + 0, (pole[2] ?? 0) + 0])
    }
    // Local knot vector construction copies the six knots around the span that starts at first + 3.
    const localKnots = knots.slice(first + 1, first + 7)
    let remaining = 4
    for (let step = -1; step < 2; step += 1) {
        remaining -= 1
        let upper = 2
        let lower = step
        for (let index = 0; index < remaining; index += 1) {
            upper += 1
            lower += 1
            const denominator = localKnots[upper] - localKnots[lower]
            const left = denominator === 0 ? 0 : (localKnots[upper] - parameter) / denominator
            for (let axis = 0; axis < 3; axis += 1) {
                local[index][axis] = local[index][axis] * left + (1 - left) * local[index + 1][axis]
            }
        }
    }
    return local[0]
}

/**
 * Evaluates the packed cubic kernel into a new point.
 * @param {number[][]} poles Cartesian control points, planar or spatial.
 * @param {number} first Index of the first of four consecutive control points.
 * @param {number[]} flatKnots Full flat-knot array.
 * @param {number} parameter Curve parameter.
 * @returns {number[]} X, Y and Z written by the kernel.
 */
function evaluateCartesianCubic(poles, first, flatKnots, parameter) {
    const point = new Float64Array(3)
    writeCartesianCubic(poles, first, flatKnots, Float64Array.of(parameter), 0, point, 0)
    return [...point]
}

const knots = [0, 0, 0, 0, 0.25, 0.625, 1.5, 1.5, 1.5, 1.5]
const spatialPoles = [
    [0.125, -2.5, 3.0625],
    [1.75, 0.5, -0.875],
    [2.5, 4.125, 1.5],
    [-3.25, 2.75, 0.3125],
    [0.5, -1.125, 6.75],
    [4.875, 0.25, -2.5]
]
const planarPoles = spatialPoles.map((pole) => [pole[0], pole[1]])

test('the Cartesian cubic matches the general de Boor reduction on spatial poles', () => {
    for (const [first, parameter] of [
        [0, 0.0625],
        [0, 0.25],
        [1, 0.4375],
        [2, 0.625],
        [2, 1.375]
    ]) {
        const expected = evaluateReferenceCubic(spatialPoles, first, knots, parameter)
        assert.deepStrictEqual(evaluateCartesianCubic(spatialPoles, first, knots, parameter), expected)
    }
})

test('the Cartesian cubic places planar poles in z = 0', () => {
    for (const [first, parameter] of [
        [0, 0.125],
        [1, 0.5],
        [2, 1.25]
    ]) {
        const point = evaluateCartesianCubic(planarPoles, first, knots, parameter)
        assert.deepStrictEqual(point, evaluateReferenceCubic(planarPoles, first, knots, parameter))
        assert.ok(Object.is(point[2], 0))
    }
})

test('the Cartesian cubic treats a null or undefined third coordinate as zero and keeps NaN', () => {
    const mixedPoles = [
        [0.125, -2.5, undefined],
        [1.75, 0.5, null],
        [2.5, 4.125],
        [-3.25, 2.75, -0],
        [0.5, -1.125, 6.75],
        [4.875, 0.25, Number.NaN]
    ]
    for (const [first, parameter] of [
        [0, 0.125],
        [1, 0.5],
        [2, 1.25]
    ]) {
        const expected = evaluateReferenceCubic(mixedPoles, first, knots, parameter)
        assert.deepStrictEqual(evaluateCartesianCubic(mixedPoles, first, knots, parameter), expected)
    }
    assert.ok(Number.isNaN(evaluateCartesianCubic(mixedPoles, 2, knots, 1.25)[2]))
})

test('the Cartesian cubic stays exact when planar and spatial poles alternate in optimized code', () => {
    for (let index = 0; index < 20000; index += 1) {
        const poles = index % 3 === 0 ? planarPoles : spatialPoles
        const parameter = 0.25 + (0.375 * (index % 97)) / 97
        assert.deepStrictEqual(evaluateCartesianCubic(poles, 1, knots, parameter), evaluateReferenceCubic(poles, 1, knots, parameter))
    }
})
