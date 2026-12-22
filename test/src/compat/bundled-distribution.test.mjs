import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import * as source from '../../../src/index.mjs'
import * as bundle from '../../../dist/src/index.mjs'
import { buildSrc } from '../../../tools/build-src.mjs'
import { buildBoxFixture } from '../../helpers/box.mjs'
import { buildIgesFixture } from '../../helpers/iges.mjs'
import { buildBrepFixture } from '../../helpers/brep.mjs'
import { createVrmlFixture } from '../../helpers/vrml-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

test('bundled ESM distribution keeps the public exports and reference import results', async () => {
    assert.deepStrictEqual(Object.keys(bundle), Object.keys(source))
    const step = buildBoxFixture({ color: [1, 0.6, 0], faceColors: { 3: [0, 0, 1] } })
    const importedStep = await bundle.ReadStepFile(step)
    assert.equal(importedStep.success, true)
    assert.equal(importedStep.meshes[0].brep_faces.length, 6)
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    assert.deepStrictEqual(importedStep, reference.ReadStepFile(step))
    assert.deepStrictEqual(importedStep, await source.ReadStepFile(step))
    assert.deepStrictEqual(await bundle.ReadFile('step', step), importedStep)
    for (const [format, reader, bytes] of [
        ['igs', 'ReadIgesFile', buildIgesFixture()],
        ['brep', 'ReadBrepFile', buildBrepFixture({ cylinder: { radius: 1.5, height: 7 } })]
    ]) {
        const expected = reference[reader](bytes, null)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(await source[reader](bytes), expected)
        assert.deepStrictEqual(await bundle[reader](bytes), expected)
        assert.deepStrictEqual(await bundle.ReadFile(format, bytes), expected)
    }
    const vrml = createVrmlFixture()
    assert.deepStrictEqual(bundle.ReadVrmlFile(vrml), source.ReadVrmlFile(vrml))
    assert.deepStrictEqual(await bundle.ReadFile('vrml', vrml), source.ReadVrmlFile(vrml))
})

test('bundled distribution is reproducible from the current source and builder', async () => {
    const result = await buildSrc({ write: false })
    assert.ok(result.outputFiles.length >= 2)
    for (const file of result.outputFiles) {
        const checkedIn = await readFile(path.resolve(file.path))
        assert.deepStrictEqual(checkedIn, Buffer.from(file.contents), `${path.relative(process.cwd(), file.path)} is stale`)
    }
})
