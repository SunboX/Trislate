import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'


test('reference straight pcurves keep line parameterization through a rounded projected endpoint', () => {
    const start = [Number.EPSILON / 4, 0.01]
    const end = [0.5 - Number.EPSILON / 2, 0.01]
    const line = StraightPcurve.buildOrderedPcurve(start, end, 0, 0.5)
    assert.equal(line.type, 'line')
    assert.deepEqual(line.origin, [...start, 0])
    assert.deepEqual(line.direction, [1, 0, 0])
    for (const parameter of [0, 0.125, 0.25, 0.5, 0.75]) {
        const expected = [start[0] + parameter, start[1]]
        assert.deepEqual(ProjectedPcurveEvaluation.evaluateUv(line, parameter), expected)
        assert.deepEqual(ProjectedPcurveEvaluation.evaluateParameters(line, parameter), expected)
    }
})

test('reference straight pcurve representation retains scaled parameterizations as B-splines', () => {
    const curve = StraightPcurve.buildOrderedPcurve([2, 3], [6, 3], 0, 2)
    assert.equal(curve.type, 'bspline_curve')
    assert.deepEqual(ProjectedPcurveEvaluation.evaluateUv(curve, 1), [4, 3])
})

test('reference line construction measures extrusion coordinates in working units', () => {
    const line = StraightPcurve.buildOrderedPcurve([4, 2], [4, 3], 10, 35.4, [1, 25.4])
    assert.equal(line.type, 'line')
    for (const [parameter, expectedV] of [[10, 2], [22.7, 2.5], [35.4, 3]]) {
        const uv = StraightPcurve.evaluateSurfaceCurve(line, parameter)
        assert.equal(uv[0], 4)
        assert.ok(Math.abs(uv[1] - expectedV) < Number.EPSILON * 4)
    }
})
