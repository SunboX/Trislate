import assert from 'node:assert/strict'
import test from 'node:test'
import { FaceSamplerTrace } from '../../../src/mesh/sampler/diagnostics.mjs'

test('input and output traces use the active face selector at the time of each event', (context) => {
    const previous = process.env.TRACE_CAD_FACE_SAMPLER_IDS
    const log = context.mock.method(console, 'error', () => {})
    const sample = { positions: [[0, 1, 2]], indices: [] }
    try {
        delete process.env.TRACE_CAD_FACE_SAMPLER_IDS
        FaceSamplerTrace.traceInput({ id: 1 }, null)
        process.env.TRACE_CAD_FACE_SAMPLER_IDS = ''
        FaceSamplerTrace.traceFace({ id: 1 }, 'empty', sample)
        process.env.TRACE_CAD_FACE_SAMPLER_IDS = '4, 7'
        FaceSamplerTrace.traceInput({ id: 7 }, null)
        FaceSamplerTrace.traceFace({ id: 1 }, 'skip', sample)
        process.env.TRACE_CAD_FACE_SAMPLER_IDS = 'all'
        FaceSamplerTrace.traceFace({ id: 1 }, 'all', sample)
        assert.deepEqual(
            log.mock.calls.map(({ arguments: [tag, data] }) => [tag, JSON.parse(data).faceId]),
            [['TRACE_FACE_SAMPLER_INPUT', 7], ['TRACE_FACE_SAMPLER', 1]]
        )
    } finally {
        if (previous === undefined) {
            delete process.env.TRACE_CAD_FACE_SAMPLER_IDS
        } else {
            process.env.TRACE_CAD_FACE_SAMPLER_IDS = previous
        }
    }
})
