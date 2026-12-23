import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { igesModels } from '../../../tools/demo/iges.mjs'

test('IGES demo models have reproducible, distinct filenames and fixed-width ASCII records', () => {
    const models = igesModels()
    assert.ok(models.length >= 3)
    assert.deepEqual(igesModels(), models)
    assert.equal(new Set(models.map(({ file }) => file)).size, models.length)
    for (const { name, file, data } of models) {
        assert.match(file, /^[a-z0-9]+(?:-[a-z0-9]+)*\.igs$/)
        assert.ok(data.startsWith(name), file)
        assert.ok(data.endsWith('\n'), file)
        for (const line of data.slice(0, -1).split('\n')) {
            assert.match(line, /^[ -~]{72}[SGDPT][ 0-9]{7}$/, file)
        }
    }
})

test('IGES demo assemblies import as individually named, placed and colored solids', async () => {
    for (const { file, data } of igesModels()) {
        const result = await ReadFile('igs', new TextEncoder().encode(data))
        assert.equal(result.success, true, file)
        const { meshes, root } = result
        assert.ok(meshes.length > 1, file)
        assert.equal(root.children.length, meshes.length, file)
        assert.equal(new Set(meshes.map((mesh) => mesh.name)).size, meshes.length, file)
        assert.ok(new Set(meshes.map((mesh) => mesh.color.join(','))).size >= 3, file)
        const centers = new Set()
        for (const [i, mesh] of meshes.entries()) {
            assert.deepEqual(root.children[i], { name: mesh.name, meshes: [i], children: [] }, file)
            assert.equal(mesh.color.length, 3, file)
            assert.ok(
                mesh.color.every((value) => value >= 0 && value <= 1),
                file
            )
            assert.equal(mesh.brep_faces.length, 6, file)
            assert.equal(mesh.index.array.length, 36, file)
            const positions = mesh.attributes.position.array
            assert.ok(positions.every(Number.isFinite), file)
            // A block is centrally symmetric, so the center of its axis-aligned bounds recovers its placement after rotation.
            const center = [0, 1, 2].map((axis) => {
                const values = positions.filter((_, j) => j % 3 === axis)
                return ((Math.min(...values) + Math.max(...values)) / 2).toFixed(4)
            })
            centers.add(center.join(','))
        }
        assert.equal(centers.size, meshes.length, file)
    }
})
