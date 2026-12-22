import { BsplineKnotInsertion } from '../../../src/brep/curves/bspline-knot-insertion.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

for (const dimension of [2, 3]) {
    test(`rational trim-knot insertion preserves every coordinate in ${dimension} dimensions`, () => {
        const original = {
            degree: 2,
            periodic: false,
            knots: [0, 1],
            mults: [3, 3],
            poles: [
                [0, 0, 0],
                [2, 3, 4],
                [5, 7, 9]
            ].map((point) => point.slice(0, dimension)),
            weights: [1, 2, 1]
        }
        const inserted = BsplineKnotInsertion.insertTrimKnots(original, [0.25, 0.75], 1e-9)
        assert.deepEqual(inserted.knots, [0, 0.25, 0.75, 1])
        assert.deepEqual(inserted.mults, [3, 2, 2, 3])
        assert.equal(inserted.poles.length, 7)
        assert.ok(inserted.poles.every((point) => point.length === dimension && point.every(Number.isFinite)))
        assert.ok(inserted.weights.every((weight) => Number.isFinite(weight) && weight > 0))
        for (const parameter of [0, 0.125, 0.25, 0.5, 0.75, 0.875, 1]) {
            const before = BsplineCurve.evaluatePoint(asCurve(original), parameter)
            const after = BsplineCurve.evaluatePoint(asCurve(inserted), parameter)
            for (let axis = 0; axis < dimension; axis += 1) assert.ok(Math.abs(after[axis] - before[axis]) < 1e-14)
        }
    })
}

/** Converts a compact knot-insertion descriptor to a 3D evaluator descriptor. */
function asCurve(curve) {
    return {
        type: 'bspline_curve',
        degree: curve.degree,
        controlPoints: curve.poles.map((point) => (point.length === 2 ? [...point, 0] : point)),
        weights: curve.weights,
        knotVector: curve.knots.flatMap((knot, index) => Array(curve.mults[index]).fill(knot)),
        domain: [curve.knots[0], curve.knots.at(-1)]
    }
}
