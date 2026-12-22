import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('prepared cylinder samples require the same exact sampling lattice and source', () => {
    const curve = { type: 'bspline_curve' },
        points = [
            { parameter: 0, point: [1, 2, 3] },
            { parameter: 0.5, point: [2, 3, 4] },
            { parameter: 1, point: [3, 4, 5] }
        ]
    const retained = { curve, scale: 1, first: 0, last: 1, step: 0.5, samples: points, alreadyTransferred: false }
    const read = (data = retained, c = curve, scale = 1, count = 3, first = 0, last = 1, transferred = false) =>
        CylinderEndpointPcurve.readPreparedCylinderSamples(data, c, scale, count, first, last, transferred)
    assert.equal(read(), points)
    assert.equal(read(retained, { ...curve }), null)
    assert.equal(read(retained, curve, 25.4), null)
    assert.equal(read(retained, curve, 1, 2), null)
    assert.equal(read(retained, curve, 1, 3, -0), null)
    assert.equal(read({ ...retained, first: -0 }, curve, 1, 3, -0), null)
    assert.equal(read({ ...retained, step: 0.5000000000000001 }), null)
    const line = { type: 'line' }
    const lineRecord = { ...retained, curve: line }
    assert.equal(read(lineRecord, line, 1, 3, 0, 1, true), null)
    assert.equal(read(lineRecord, line, 1, 3, 0, 1, false), points)
})

test('rejected cylindrical line uses its original truthy transfer direction', () => {
    const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1], radius: 1 }
    const curve = { type: 'line', origin: [1, 0, 0], direction: [0, 2, 1], domain: [0, 1] }
    const settings = { lengthUnitScale: 1 }
    const a = AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve(curve, surface, {
        ...settings,
        workingCurveAlreadyTransferred: 'yes'
    })
    assert.ok(a)
    const uv = ProjectedPcurveEvaluation.evaluateUv(a, 0.5)
    assert.ok(Math.abs(uv[0] - Math.atan2(1, 1)) < 1e-9)
    assert.ok(Math.abs(uv[1] - 0.5) < 1e-9)
})
