import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { ProjectedCurveOnSurface } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'


test('projected pcurves preserve distinct adaptor tessellation and direct deflection probes', () => {
    const surface = {
        type: 'bspline_surface',
        sourceKind: 'direct',
        uDegree: 1,
        vDegree: 1,
        controlPoints: [[[0, 0, 0], [0, 5, 0]], [[7, 0, 0], [7, 5, 0]]],
        weights: null,
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        uDomain: [0, 1],
        vDomain: [0, 1]
    }
    const curve = {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: [[0.3, 0.7, 0], [2.1, 4.3, 0], [4.7, 0.8, 0], [6.2, 3.1, 0]],
        weights: null,
        knotVector: [0, 0, 0, 0, 1, 1, 1, 1],
        domain: [0, 1]
    }
    const evaluation = ProjectedCurveOnSurface.buildEvaluation(curve, surface)
    assert.ok(evaluation?.pcurve)

    // Edge sampling evaluates the pcurve with cached polynomial coefficients for the current span.
    // Deflection refinement evaluates the pcurve directly.
    // These evaluations differ by ulps; those bits decide cocircular Delaunay diagonals.
    let distinctProbeCount = 0
    for (const parameter of [0.17, 0.29, 0.43, 0.67, 0.83]) {
        const adaptorUv = BsplineCurve.evaluatePoint(evaluation.pcurve, parameter).slice(0, 2)
        const directUv = BsplineCurve.evaluateParametricPosition(evaluation.pcurve, parameter).slice(0, 2)
        assert.deepEqual(evaluation.evaluateUv(parameter), adaptorUv)
        assert.deepEqual(evaluation.evaluateParameters(parameter), directUv)
        if (adaptorUv.some((value, index) => value !== directUv[index])) distinctProbeCount += 1
    }
    assert.ok(distinctProbeCount > 0)
})
