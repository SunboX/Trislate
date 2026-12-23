import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildVrmlScenes } from '../../helpers/vrml-scenes.mjs'
import { ModelCorpus } from '../../../tools/lib/model-corpus.mjs'
import { buildStepScenes } from '../../../tools/generate-step-scenes.mjs'

const models = new URL('../../testfiles/', import.meta.url)

test('the gallery manifest contains exactly the reproducible STEP and VRML scenes', async () => {
    const step = buildStepScenes()
    const vrml = buildVrmlScenes()
    const manifest = JSON.parse(await readFile(new URL('models-manifest.json', models), 'utf8'))
    assert.equal(step.size, 48)
    assert.equal(vrml.size, 19)
    assert.deepEqual(manifest, await ModelCorpus.collect())
    assert.deepEqual(Object.keys(manifest.modelFolders), ['step-scenes', 'vrml-scenes'])
    assert.equal(manifest.defaultModelFolder, 'step-scenes')
    assert.equal(manifest.modelCount, step.size)
    assert.deepEqual(manifest.models, manifest.modelFolders['step-scenes'].models)

    for (const [folder, scenes] of [
        ['step-scenes', step],
        ['vrml-scenes', vrml]
    ]) {
        const gallery = manifest.modelFolders[folder]
        const files = Array.from(scenes.keys()).sort()
        const entries = await readdir(new URL(folder + '/', models))
        assert.deepEqual(entries.filter((name) => /\.(?:ste?p|wrl|vrml)$/i.test(name)).sort(), files)
        assert.equal(gallery.modelCount, scenes.size)
        assert.deepEqual(gallery.models.map((model) => model.fileName).sort(), files)
        for (const model of gallery.models) {
            assert.equal(model.path, `./${folder}/${encodeURIComponent(model.fileName)}`)
            const stored = await readFile(ModelCorpus.resolve(model.path))
            assert.equal(stored.length, model.sizeBytes)
            assert.ok(stored.equals(Buffer.from(scenes.get(model.fileName))), model.fileName)
        }
    }
})

test('every generated scene imports with triangles and places all its assembly occurrences', async () => {
    const occurrences = new Map([
        ['gear-array.step', 5],
        ['sleeve-array.step', 3],
        ['honeycomb.step', 7],
        ['rotor.step', 8],
        ['panel-grid.step', 9]
    ])
    for (const [file, bytes] of buildStepScenes()) {
        const result = await ReadStepFile(bytes)
        assert.equal(result.success, true, file)
        const meshes = result.meshes
        assert.equal(meshes.length, occurrences.get(file) ?? 1, file)
        for (const mesh of meshes) {
            assert.ok(mesh.index.array.length > 0, file)
            assert.equal(mesh.index.array.length % 3, 0, file)
        }
        if (occurrences.has(file)) {
            const children = result.root.children[0].children
            assert.deepEqual(
                children.map((child) => child.meshes),
                meshes.map((_, index) => [index]),
                file
            )
            // The first point belongs to the same part vertex in every instance.
            // Different placements must move that vertex even when all origins coincide.
            const starts = meshes.map((mesh) => mesh.attributes.position.array.slice(0, 3).join(','))
            assert.equal(new Set(starts).size, meshes.length, file)
        }
    }
})
