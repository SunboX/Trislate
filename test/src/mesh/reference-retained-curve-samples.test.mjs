import { PcurveEvaluation } from '../../../src/mesh/sampler/bspline/rails/curve-on-surface-evaluation.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

// Reference edge discretization appends both endpoint parameters even when
// topology repair merged their 3D vertices. The two pcurve positions remain distinct.
test('coincident physical vertices retain parameter-distinct curve-on-surface samples', () => {
    const pcurve = { type: 'line' }
    const samples = [
        { position: [1, 2, 3], uv: WorkingUv.create(2, 4, 2, 8, 1, 2), parameter: 0, pcurve },
        { position: [1, 2, 3], uv: WorkingUv.create(2, 5, 2, 10, 1, 2), parameter: 1, pcurve }
    ]
    const result = PcurveEvaluation.copyEdgeSamples(samples)
    assert.equal(result.length, 2)
    assert.deepStrictEqual(
        result.map((sample) => sample.parameter),
        [0, 1]
    )
    assert.deepStrictEqual(
        result.map((sample) => sample.uv),
        [
            [2, 4],
            [2, 5]
        ]
    )
    assert.deepStrictEqual(
        result.map((sample) => WorkingUv.read(sample.uv, [1, 2])),
        [
            [2, 8],
            [2, 10]
        ]
    )
    assert.ok(result.every((sample) => sample.pcurve === pcurve))
    assert.notStrictEqual(result[0].position, samples[0].position)
    assert.notStrictEqual(result[1].uv, samples[1].uv)
})
