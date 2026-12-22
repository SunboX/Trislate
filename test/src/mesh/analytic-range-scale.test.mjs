import assert from 'node:assert/strict'
import test from 'node:test'
import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'

const frame = { origin: [0.3, -1.2, 0.7], xAxis: [0, 1, 0], yAxis: [-1, 0, 0], zAxis: [0, 0, 1] }
const surfaces = [
    { type: 'plane', ...frame },
    { type: 'cylinder', ...frame, radius: 0.2745809360461 },
    { type: 'sphere', ...frame, radius: 0.325 },
    { type: 'torus', ...frame, majorRadius: 1, minorRadius: 0.2 }
]
const boundary = [
    [0.13, -0.23],
    [1.97, -0.11],
    [2.4, 0.81],
    [0.4, 0.52]
]

test('closed-form supports reuse the measured range lengths with the scale of a second traversal', (t) => {
    const axisLength = t.mock.method(BsplineRangeScale, 'computeSurfaceAxisLength')
    const transform = [
        [0, -1, 0, 3],
        [1, 0, 0, -2],
        [0, 0, 1, 0.2],
        [0, 0, 0, 1]
    ]
    for (const surface of surfaces) {
        for (const settings of [{}, { supportTransform: transform }]) {
            axisLength.mock.resetCalls()
            const reused = BsplineRangeScale.buildSurfaceRangeScale(surface, boundary, settings)
            assert.equal(axisLength.mock.callCount(), 2, surface.type)
            // A diagnostic segment sink disables the reuse, so the working traversal runs again.
            const traversed = BsplineRangeScale.buildSurfaceRangeScale(surface, boundary, { ...settings, debugSegments: [] })
            assert.equal(axisLength.mock.callCount(), 6, surface.type)
            assert.ok(reused, surface.type)
            assert.deepStrictEqual(reused, traversed, surface.type)
        }
    }
})
