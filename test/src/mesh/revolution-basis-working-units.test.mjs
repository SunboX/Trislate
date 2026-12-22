import { RevolutionPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/revolution-interpolation.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


const frame = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }

for (const basis of [
    { type: 'line', origin: [2, 0, 0], direction: [0, 0, 1], domain: [-2, 3] },
    { type: 'ellipse', ...frame, majorRadius: 2, minorRadius: 1, domain: [-2, 3] },
    { type: 'hyperbola', ...frame, majorRadius: 2, minorRadius: 1, domain: [-2, 3] },
    { type: 'parabola', ...frame, focalLength: 0.5, domain: [-2, 3] },
    {
        type: 'bspline_curve',
        degree: 1,
        controlPoints: [[2, 0, 0], [3, 0, 4]],
        knotVector: [0, 0, 1, 1],
        weights: [1, 1],
        domain: [0, 1]
    }
]) {
    test(`revolution ${basis.type} transfer preserves reference parameter units`, () => {
        const surface = { type: 'surface_of_revolution', ...frame, basisCurve: basis }
        const working = RevolutionPcurveInterpolation.buildWorkingSurfaceOfRevolution(surface, 10)
        const lengthParameter = basis.type === 'line' || basis.type === 'parabola'
        const parameter = 0.3
        const expected = AnalyticGeometry.evaluateSurface(surface, [0.4, parameter]).position.map((value) => value * 10)
        const actual = AnalyticGeometry.evaluateSurface(working, [0.4, lengthParameter ? parameter * 10 : parameter]).position
        actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < 1e-12))
        assert.deepEqual(working.basisCurve.domain, basis.domain.map((value) => (lengthParameter ? value * 10 : value)))
    })
}
