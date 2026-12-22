import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { resolveConicalRangeSupportBounds } from '../../../src/mesh/sampler/geometry/bounds/conical-support-bounds.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {}, printErr: () => {}
})

test('cone latitude singularities use the linear tolerance in working coordinates', async () => {
    const reference = await referenceReady
    for (const [radius, scale] of [[5e-8, 1000], [5e-5, 0.001], [1e-7, 1], [1.0000000001e-7, 1], [2e-7, 0.1]]) {
        const surface = {
            type: 'cone', origin: [0.13, -0.27, 0.41], xAxis: [0.8, 0, -0.6], yAxis: [0, 1, 0], zAxis: [0.6, 0, 0.8],
            radius, semiAngle: 0.37
        }
        const working = { ...surface, radius: radius * scale, origin: surface.origin.map((value) => value * scale) }
        const expected = reference.TraceAnalyticSurfaceParameters({
            surface: working,
            points: [working.origin.map((value, axis) => value + working.radius * working.xAxis[axis])],
            bounds: [-0.31, 1.73, 0, 0]
        })
        assert.equal(expected.success, true)
        const actual = resolveConicalRangeSupportBounds(surface, [-0.31, 0], [1.73, 0], scale)
        for (const kind of ['min', 'max']) {
            for (const axis of [0, 1, 2]) {
                const difference = Math.abs(actual[kind][axis] - expected.bounds[kind][axis] / scale)
                assert.ok(difference < 2e-15, `${JSON.stringify({ radius, scale, kind, axis, difference })}`)
            }
        }
    }
})
