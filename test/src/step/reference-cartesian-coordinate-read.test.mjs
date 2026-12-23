import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildEmptyPlanarFaceFixture } from '../helpers/empty-planar-face-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const encode = new TextEncoder()
const decode = new TextDecoder()

for (const faceted of [false, true]) {
    test(`STEP vertex coordinates use the reference schema reader for ${faceted ? 'polyloops' : 'edge loops'}`, async () => {
        const points = [[0.125, -1.7, 0], [4.25, -1.7, 0], [4.25, 3.6, 0], [0.125, 3.6, 0]]
        const { bytes } = createPlanarWireFixture(points, [[0, 1, 2, 3]], { faceted })
        const base = decode.decode(bytes)
        const original = "CARTESIAN_POINT('',(0.125,-1.7,0))"
        assert.ok(base.includes(original))
        for (const coordinates of [
            '0.125,-1.7,0,99.,15.',
            '1e-7,-1.7,0.',
            "'2.75',-1.7,0.",
            'LENGTH_MEASURE(2.75),-1.7,0.',
            '0.125,-1.7,$',
            '0.125,-1.7,(3.)',
            '-0.,-1.7,-0.'
        ]) {
            const changed = encode.encode(base.replace(original, `CARTESIAN_POINT('',(${coordinates}))`))
            for (const linearUnit of ['millimeter', 'inch']) {
                const options = { linearUnit }
                const expected = (await reference).ReadStepFile(changed, options)
                assert.equal(expected.meshes[0].index.array.length, 6)
                assert.deepEqual(await ReadStepFile(changed, options), expected, coordinates)
            }
        }
    })
}

test('the reference empty face and its bounded companion survive an unreadable vertex component', async () => {
    const bytes = buildEmptyPlanarFaceFixture({ normal: [0.6, 0, 0.8], includeBoundedFace: true })
    const options = { linearUnit: 'meter' }
    const expected = (await reference).ReadStepFile(bytes, options)
    assert.deepEqual(expected.meshes.map((mesh) => mesh.index.array.length), [0, 6])
    const actual = await ReadStepFile(bytes, options, {
        parallelMesh: {
            /** Exercises the ordinary worker job input and complete assembled result. */
            runMeshJobs(jobs, run) {
                return Promise.all(structuredClone(jobs).map(run))
            }
        }
    })
    assert.deepEqual(actual, expected)
})
