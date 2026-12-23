import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceMesh } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceFactory = createRequire(import.meta.url)(REFERENCE_MODULE)

test('planar STEP transfer discards contradictory supplied pcurves before reference frontier meshing', async (context) => {
    const reference = await referenceFactory({ print() {}, printErr() {} })
    const points = [
        [-4.3, 0, 0],
        [4.3, 0, 0]
    ]
    const edgeCurves = [{ type: 'circle', center: [0, 0, 0], radius: 4.3 }]
    for (const options of [{}, { faceSameSense: false }, { millimetersPerUnit: 25.4, lengthUnitName: 'inch' }]) {
        await context.test(JSON.stringify(options), async () => {
            const { bytes: plain } = createPlanarWireFixture(points, [[0, 1]], { ...options, edgeCurves })
            const { bytes } = createPlanarWireFixture(points, [[0, 1]], { ...options, edgeCurves, providedPlanePcurves: true })
            const expected = reference.ReadStepFile(bytes, null)
            const withoutPcurves = reference.ReadStepFile(plain, null)
            const actual = await ReadStepFile(bytes, null)
            assert.equal(actual.success, true)
            assert.equal(expected.success, true)
            assert.equal(withoutPcurves.success, true)
            assert.deepEqual(expected.meshes, withoutPcurves.meshes)
            const parity = compareReferenceMesh(actual.meshes[0], expected.meshes[0])
            assert.equal(parity.equal, true, JSON.stringify(parity))
        })
    }
})
