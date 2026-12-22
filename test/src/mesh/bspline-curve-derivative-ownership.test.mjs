import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('all requested curve derivatives remain independently owned across cache spans and rational conversion', () => {
    for (const degree of [1, 2, 3, 5]) {
        for (const rational of [false, true]) {
            const curve = {
                type: 'bspline_curve',
                degree,
                domain: [-0.3, 1.4],
                knotVector: [...new Array(degree + 1).fill(-0.3), 0.2, 0.65, ...new Array(degree + 1).fill(1.4)],
                controlPoints: Array.from({ length: degree + 3 }, (_, index) => [index * 0.7, Math.sin(index * 0.3), index * index * 0.09]),
                weights: rational ? Array.from({ length: degree + 3 }, (_, index) => 0.7 + index * 0.13) : null
            }
            for (const parameter of [-0.31, -0.3, 0, 0.2, 0.65, 0.88, 1.4, 1.41]) {
                for (const order of [0, 1, 2, 3]) {
                    const options = { clampParameter: false }
                    const actual = BsplineCurve.evaluateDerivatives(curve, parameter, order, options)
                    const expected = structuredClone(actual)
                    assert.equal(actual.length, order + 1)
                    assert.ok(actual.every((vector) => vector.length === 3))
                    actual.forEach((vector) => vector.fill(999))
                    actual.push([999, 999, 999])
                    assert.deepEqual(BsplineCurve.evaluateDerivatives(curve, parameter, order, options), expected)
                }
            }
        }
    }
})
