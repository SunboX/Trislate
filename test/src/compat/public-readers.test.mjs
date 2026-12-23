import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import * as importer from '../../../src/index.mjs'
import { buildBoxFixture } from '../../helpers/box.mjs'
import { buildIgesFixture } from '../../helpers/iges.mjs'
import { buildBrepFixture } from '../../helpers/brep.mjs'
import { createVrmlFixture } from '../../helpers/vrml-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('the public readers return the reference results for STEP, IGES and BREP', async () => {
    const step = buildBoxFixture({ color: [1, 0.6, 0], faceColors: { 3: [0, 0, 1] } })
    const imported = await importer.ReadStepFile(step)
    assert.equal(imported.success, true)
    assert.equal(imported.meshes[0].brep_faces.length, 6)
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    assert.deepStrictEqual(imported, reference.ReadStepFile(step))
    assert.deepStrictEqual(await importer.ReadFile('step', step), imported)
    for (const [format, reader, bytes] of [
        ['igs', 'ReadIgesFile', buildIgesFixture()],
        ['brep', 'ReadBrepFile', buildBrepFixture({ cylinder: { radius: 1.5, height: 7 } })]
    ]) {
        const expected = reference[reader](bytes, null)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(await importer[reader](bytes), expected)
        assert.deepStrictEqual(await importer.ReadFile(format, bytes), expected)
    }
})

test('the format dispatch reads VRML like the VRML reader', async () => {
    const vrml = createVrmlFixture()
    const imported = importer.ReadVrmlFile(vrml)
    assert.equal(imported.success, true)
    assert.deepStrictEqual(await importer.ReadFile('vrml', vrml), imported)
})
