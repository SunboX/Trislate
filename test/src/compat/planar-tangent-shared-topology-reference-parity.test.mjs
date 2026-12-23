import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const shared of [false, true]) {
    test(`planar circular intersections retain reference physical edges${shared ? ' across a shared face' : ''}`, async () => {
        for (const radius of [0.6, 1.7]) {
            for (const separation of [-0.03, 0, 0.03]) {
                for (const parameters of [null, { linearUnit: 'foot' }]) {
                    const center = [10 - radius + separation, 6, 0]
                    const points = [
                        [0, 0, 0],
                        [10, 0, 0],
                        [10, 12, 0],
                        [0, 12, 0],
                        [center[0], center[1] + radius, 0],
                        [center[0], center[1] - radius, 0]
                    ]
                    const circle = { type: 'circle', center, radius }
                    const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3], [4, 5]], {
                        edgeCurves: { 4: circle, 5: circle },
                        ...(shared ? { sharedEdgeCompanion: { loopIndex: 1, edgeIndex: 0, offset: [-2 * radius, 0, 0] } } : {})
                    })
                    const actual = await ReadStepFile(bytes, parameters)
                    const expected = reference.ReadStepFile(bytes, parameters)
                    assert.equal(expected.success, true)
                    assert.deepStrictEqual(actual, expected, JSON.stringify({ radius, separation, parameters }))
                }
            }
        }
    })
}
