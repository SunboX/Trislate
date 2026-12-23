import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { projectSphericalParameters } from '../../../src/brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

for (const radius of [0.7, 3.1, 41]) {
    for (const rotate of [false, true]) {
        test(`spherical seam angles retain reference computational normalization: ${radius}, ${rotate}`, async () => {
            const descriptor = {
                type: 'sphere', origin: [0, 0, 0], radius,
                xAxis: rotate ? [0, 1, 0] : [1, 0, 0],
                zAxis: rotate ? [1, 0, 0] : [0, 0, 1]
            }
            const yAxis = rotate ? [0, 0, 1] : [0, 1, 0]
            const points = [-4, -2, -1, -0.5, 0, 0.5, 1, 2, 4].map((factor) =>
                descriptor.xAxis.map((value, axis) => radius * value + radius * Number.EPSILON * factor * yAxis[axis])
            )
            const expected = (await referencePromise).TraceAnalyticSurfaceParameters({ surface: descriptor, points })
            assert.equal(expected.success, true)
            for (let index = 0; index < points.length; index += 1) {
                const actual = projectSphericalParameters(expected.surface, points[index])
                assert.deepEqual(actual, expected.samples[index].rawUv)
            }
        })
    }
}
