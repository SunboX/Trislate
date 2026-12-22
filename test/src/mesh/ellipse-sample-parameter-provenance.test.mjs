import { EllipseSampleParameters } from '../../../src/mesh/sampler/sampling/ellipse-sample-parameters.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { EdgeSampleChainUtils } from '../../../src/mesh/sampler/sampling/edge-sample-chain-utils.mjs'

test('ellipse source parameters survive wire ownership without an inverse XYZ projection', () => {
    const ellipse = {
        type: 'ellipse', origin: [1000, 2000, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1],
        majorRadius: 0.02, minorRadius: 0.01
    }
    const parameter = 0.37
    const position = EllipseSampleParameters.retainParameter(AnalyticGeometry.evaluateEllipsePoint(ellipse, parameter), ellipse, parameter)
    assert.notEqual(AnalyticGeometry.pointAngleOnEllipse(ellipse, position), parameter, 'The sample exercises a lossy inverse projection')
    const endpoint = AnalyticGeometry.evaluateEllipsePoint(ellipse, 0.6)
    const chains = EdgeSampleChainUtils.orderConnectedWire([
        [{ position, uv: [0, 0] }, { position: endpoint, uv: [0, 1] }],
        [{ position: endpoint, uv: [0, 1] }, { position, uv: [0, 0] }]
    ])
    const copy = chains.flatMap((chain) => chain.samples).find((sample) => sample.position[0] === position[0]).position
    assert.notEqual(copy, position)
    assert.equal(EllipseSampleParameters.getRetainedParameter(copy, ellipse), parameter)
    assert.equal(EllipseSampleParameters.getRetainedParameter(copy, { ...ellipse, majorRadius: 0.03 }), null)
    copy[1] += 0.001
    assert.equal(EllipseSampleParameters.getRetainedParameter(copy, ellipse), null)
})
