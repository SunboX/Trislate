import { PcurveRailSampling } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-sampling.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('stored straight pcurve endpoint residuals remain available to the range splitter', () => {
    const surface = {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [[0, 0, 0], [0, 1, 0]],
            [[1, 0, 0], [1, 1, 0]]
        ]
    }
    const uv = [0.4, 1.8912857286475325e-10]
    const evaluation = {
        pcurve: { type: 'bspline_curve', degree: 1, endpointLineProjectionState: { probes: [uv, uv, uv, uv] } },
        evaluateUv: () => uv.slice()
    }
    assert.deepEqual(PcurveRailSampling.resolveBaseUv(surface, null, 0, [0.4, 0, 0], true, evaluation), uv)
})
