import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineIsoProjection } from '../../../src/brep/surfaces/bspline/projection/surface-iso-curve-projection.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('near-closing open B-spline isos retain a later exact minimum over an earlier distant root', () => {
    const poles = [
        [0, 0, 0],
        [0.5, 1, 0],
        [1, 0, 0],
        [0.5, -1, 0],
        [0, 0.00001, 0]
    ]
    const curve = { type: 'bspline_curve', degree: 2, controlPoints: poles, knotVector: [0, 0, 0, 1, 1, 2, 2, 2], domain: [0, 2] }
    const surface = {
        type: 'bspline_surface',
        uDegree: 2,
        vDegree: 1,
        uDomain: [0, 2],
        vDomain: [0, 1],
        uKnotVector: curve.knotVector,
        vKnotVector: [0, 0, 1, 1],
        controlPoints: poles.map((point) => [point, [point[0], point[1], 1]])
    }
    const parameter = 1.99999
    const point = BsplineCurve.evaluateParametricPosition(curve, parameter)
    const projected = BsplineIsoProjection.projectPointToIsoLine(surface, point, 1, 0, { precision: 1e-7 })
    assert.ok(Math.abs(projected.uv[0] - parameter) < 1e-13, JSON.stringify(projected))
    assert.ok(projected.distance < 1e-20)
})
