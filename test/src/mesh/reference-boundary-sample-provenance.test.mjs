import { PcurveEndpoints } from '../../../src/mesh/sampler/pcurves/endpoint-utils.mjs'
import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('pcurve healing clones retain independent reference XYZ and UV provenance', () => {
    const position = WorkingPoint.retain([0.13, 0.27, 0.19], [0.48100000000000004, 0.9990000000000001, 0.703], 3.7)
    const uv = WorkingUv.retain([0.31, 0.23], [0.31, 0.8510000000000001], [1, 3.7])
    const sample = { position, uv, parameter: 0.41 }
    const cloned = PcurveEndpoints.cloneBoundaryChainSample(sample)
    assert.notEqual(cloned.position, position)
    assert.notEqual(cloned.uv, uv)
    assert.deepEqual(WorkingPoint.read(cloned.position, 3.7), WorkingPoint.read(position, 3.7))
    assert.deepEqual(WorkingUv.read(cloned.uv, [1, 3.7]), WorkingUv.read(uv, [1, 3.7]))
    cloned.position[0] += 1
    cloned.uv[0] += 1
    assert.equal(WorkingPoint.read(cloned.position, 3.7), null)
    assert.equal(WorkingUv.read(cloned.uv, [1, 3.7]), null)
    assert.equal(sample.position[0], 0.13)
    assert.equal(sample.uv[0], 0.31)
})
