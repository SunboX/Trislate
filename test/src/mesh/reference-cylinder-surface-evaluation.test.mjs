import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const frame of [
    { xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    { xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
    { xAxis: [1, 2, -1], zAxis: [2, -1, 3] }
]) {
    test(`cylinder positions preserve coefficient and translation arithmetic in frame ${JSON.stringify(frame)}`, async () => {
        const reference = await referencePromise
        for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
            for (const radius of [0, 0.37, 2.3, 8.17]) {
                for (const origin of [[0, 0, 0], [1.37, -2.19, 0.71]]) {
                    const surface = {
                        type: 'cylinder', ...frame, origin: origin.map((value) => value * scale), radius: radius * scale
                    }
                    const uvs = [-Math.PI, -0.23, 0, 0.47, Math.PI, Math.PI * 2].flatMap((u) =>
                        [-0.71, 0, 4.13].map((v) => [u, v * scale]))
                    const expected = reference.TraceAnalyticSurfaceParameters({ surface, points: [surface.origin], evaluationUvs: uvs })
                    assert.equal(expected.success, true)
                    const transferred = { ...surface, ...expected.surface }
                    assert.deepEqual(uvs.map((uv) => AnalyticGeometry.evaluateSurface(transferred, uv).position), expected.evaluations,
                        JSON.stringify({ scale, radius, origin }))
                }
            }
        }
    })
}

test('analytic surface diagnostics reject malformed or nonfinite parameter arrays', async () => {
    const reference = await referencePromise
    const surface = { type: 'cylinder', origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1], radius: 1 }
    for (const evaluationUvs of [null, {}, [[0]], [[0, Infinity]], [[NaN, 0]], new Array(4097).fill([0, 0])]) {
        assert.equal(reference.TraceAnalyticSurfaceParameters({ surface, points: [[0, 0, 0]], evaluationUvs }).success, false)
    }
})
