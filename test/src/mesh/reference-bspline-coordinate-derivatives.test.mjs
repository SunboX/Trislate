import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineSurfacePolynomial } from '../../../src/brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Actual second-order curve evaluation from polynomial/rational curves with varied degrees.
const fixtures = JSON.parse(
    readFileSync(new URL('../helpers/reference-bspline-coordinate-derivatives.json', import.meta.url), 'utf8'),
    (key, value) => (value === '__negative_zero__' ? -0 : value)
)

test('coordinate reductions preserve cached B-spline positions and derivatives at knots and extrapolated parameters', () => {
    for (const { curve, adaptorBounds, samples } of fixtures) {
        const original = structuredClone(curve)
        for (const { parameter, derivatives } of samples) {
            const result = BsplineCurve.evaluateDerivatives(curve, parameter, 2, { clampParameter: false, adaptorBounds })
            assert.deepEqual(result, derivatives)
            result.forEach((vector) => vector.fill(999))
            assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, parameter, 2, { clampParameter: false, adaptorBounds }), derivatives)
        }
        assert.deepEqual(curve, original)
    }
})

test('in-place cubic Bohm conversion retains caller buffer precision and offset stores', () => {
    const knots = [0, 1, 2, 3, 4, 5]
    for (const dimension of [3, 4]) {
        const offset = 1
        const input = Float32Array.from({ length: 2 + dimension * 4 }, (_, index) => Math.sin(index * index) * 9)
        const expected = input.slice()
        for (let axis = 0; axis < dimension; axis++) {
            const column = Float32Array.from({ length: 4 }, (_, row) => input[offset + dimension * row + axis])
            BsplineSurfacePolynomial.applyCacheBohm(2.7, 3, 3, knots, 1, column)
            for (let row = 0; row < 4; row++) {
                expected[offset + dimension * row + axis] = column[row]
            }
        }
        BsplineSurfacePolynomial.applyCacheBohmAtOffset(2.7, 3, 3, knots, dimension, input, offset)
        assert.deepEqual(input, expected)
    }
})

test('overlapping knot and pole views retain the intermediate writes used by subsequent divisions', () => {
    for (const [dimension, expected] of [
        [3, [0.5, 1.5, 2.5, 3, 3, 3, 0, 0, 0, -0, -0, -0]],
        [4, [0.33333333333333337, 1.3333333333333335, 2.3333333333333335, 3.3333333333333335, 4, 4, 4, 4, 0, 0, 0, 0, -0, -0, -0, -0]]
    ]) {
        const poles = Float64Array.from({ length: dimension * 4 }, (_, index) => index + 1)
        BsplineSurfacePolynomial.applyCacheBohm(2.5, 3, 3, poles.subarray(0, 6), dimension, poles)
        assert.deepEqual(Array.from(poles), expected)
    }
})

test('a cubic polynomial builder converts its private double poles identically to the complete in-place conversion', () => {
    for (const dimension of [3, 4]) {
        for (const knots of [[0, 0, 0, 1, 1, 1], [0, 1, 2, 3, 4, 5]]) {
            for (const parameter of [-2.5, 0, 0.375, 3.5]) {
                const poles = Array.from({ length: dimension * 5 }, (_, index) => index === 7 ? -0 : Math.sin(index * 1.3))
                const expected = poles.slice()
                BsplineSurfacePolynomial.applyCacheBohm(parameter, 3, 3, knots, dimension, expected, dimension)
                BsplineSurfacePolynomial.convertOwnedSpan(parameter, 3, knots, dimension, poles, dimension)
                assert.deepEqual(poles, expected)
            }
        }
    }
})
