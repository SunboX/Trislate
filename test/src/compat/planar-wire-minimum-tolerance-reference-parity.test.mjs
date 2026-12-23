import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const referencePromise = require(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const linearUnit of ['foot', 'meter']) {
    for (const companionFirst of [false, true]) {
        test(`shared planar faces match reference in ${linearUnit} with companion first ${companionFirst}`, async () => {
            const points = [
                [0, 0, 0], [20, 0, 0], [20, 20, 0], [20, 5, 0], [20.00002, 5, 0],
                [20.00002, 19, 0], [30, 19, 0], [30, 30, 0], [0, 30, 0]
            ]
            const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3, 4, 5, 6, 7, 8]], {
                lengthUncertainty: 1e-5,
                companionFirst,
                sharedEdgeCompanion: { loopIndex: 0, edgeIndex: 0, offset: [0, 0, 5] }
            })
            const parameters = { linearUnit }
            const reference = await referencePromise
            assert.deepEqual(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters))
        })
    }
}

for (const faceSameSense of [false, true]) {
    for (const boundSameSense of [false, true]) {
        for (const reverseLineCurves of [false, true]) {
            for (const linearUnit of ['foot', 'meter']) {
                const description =
                    `collapsed planar notch follows reference traversal for face ${faceSameSense}, bound ${boundSameSense}, ` +
                    `curves ${reverseLineCurves}, unit ${linearUnit}`
                test(description, async () => {
                    const offset = 0.00002
                    const points = [
                        [0, 0, 0],
                        [20, 0, 0],
                        [20, 20, 0],
                        [20, 5, 0],
                        [20 + offset, 5, 0],
                        [20 + offset, 19, 0],
                        [30, 19, 0],
                        [30, 30, 0],
                        [0, 30, 0]
                    ]
                    const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3, 4, 5, 6, 7, 8]], {
                        faceSameSense,
                        boundSameSense,
                        reverseLineCurves
                    })
                    const parameters = { linearUnit }
                    const reference = await referencePromise
                    assert.deepEqual(await ReadStepFile(bytes, parameters), reference.ReadStepFile(bytes, parameters))
                })
            }
        }
    }
}
