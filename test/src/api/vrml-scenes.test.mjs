import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { ReadVrmlFile } from '../../../src/api/vrml-importer.mjs'
import { buildVrmlScenes } from '../../helpers/vrml-scenes.mjs'

const directory = new URL('../../testfiles/vrml-scenes/', import.meta.url)

test('generated VRML scenes reproduce every mesh and placement', async () => {
    const scenes = buildVrmlScenes()
    const files = (await readdir(directory)).filter((name) => name.endsWith('.wrl'))
    assert.equal(scenes.size, 19)
    assert.deepEqual(files.sort(), [...scenes.keys()].sort())
    for (const [file, scene] of scenes) {
        const source = await readFile(new URL(file, directory), 'utf8')
        assert.equal(source.replace(/\r\n/g, '\n'), scene, file)
        const result = ReadVrmlFile(source, { fileName: file, linearUnit: 'meter' })
        assert.equal(result.success, true, file)
        // Each definition draws a Shape, and every USE in these scenes places another copy.
        const instances = scene.match(/\bShape\s*\{|\bUSE\s+/g).length
        assert.equal(result.meshes.length, instances, file)
        assert.equal(result.root.children.length, instances, file)
        for (const mesh of result.meshes) {
            const positions = mesh.attributes.position.array
            const indices = mesh.index.array
            assert.ok(positions.length > 0 && positions.length % 3 === 0 && positions.every(Number.isFinite), file)
            assert.ok(indices.length > 0 && indices.length % 3 === 0, file)
            assert.ok(indices.every((index) => Number.isInteger(index) && index >= 0 && index < positions.length / 3), file)
            assert.ok(mesh.color?.length === 3 && mesh.color.every(Number.isFinite), file)
        }
    }
})
