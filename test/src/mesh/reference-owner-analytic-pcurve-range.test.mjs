import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildOwnerAnalyticPcurve } from '../../../src/mesh/sampler/pcurves/owner-analytic-pcurve.mjs'

test('analytic pcurve projection keeps its pre-copy range without expanding a physical fragment', () => {
    const curve = {
        type: 'ellipse',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        zAxis: [0, 0, 1],
        majorRadius: 2,
        minorRadius: 1,
        domain: [0, 2 * Math.PI]
    }
    const surface = { type: 'linear_extrusion', basisCurve: curve, extrusionVector: [0, 0, 1] }
    const settings = { lengthUnitScale: 1, modelPrecision: 1e-6 }
    const original = [0.2, 0.9]
    const copied = [original[0], original[0] + (original[1] - original[0])]
    assert.notEqual(copied[1], original[1])
    const edge = {
        id: 1,
        curveMatchesEdgeOrientation: true,
        transferredParameterRange: copied,
        workingParameterRange: copied,
        workingParameterScale: 1,
        pcurveProjectionWorkingRange: original,
        pcurveProjectionScale: 1
    }
    const full = buildOwnerAnalyticPcurve(edge, curve, surface, copied, settings)
    const expectedFull = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, surface, ...original, settings)
    assert.ok(full)
    assert.deepEqual(full, expectedFull)

    const interval = [original[0], 0.6]
    const fragment = { ...edge, transferredParameterRange: interval }
    const actualFragment = buildOwnerAnalyticPcurve(fragment, curve, surface, interval, settings)
    const expectedFragment = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, surface, ...interval, settings)
    assert.ok(actualFragment)
    assert.deepEqual(actualFragment, expectedFragment)
})
