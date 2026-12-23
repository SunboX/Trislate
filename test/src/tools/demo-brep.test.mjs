import assert from 'node:assert/strict'
import test from 'node:test'

import { ReadFile } from '../../../src/api/read-file.mjs'
import { brepModels } from '../../../tools/demo/brep.mjs'

/**
 * Checks the geometry of each placed solid after the importer splits vertices by face.
 * @param {import('../../../src/api/types.mjs').ImportMesh} mesh Single solid in assembly coordinates.
 * @returns {void}
 */
function assertClosedSolid(mesh) {
    const points = mesh.attributes.position.array
    const indices = mesh.index.array
    assert.ok(points.length > 0 && points.every(Number.isFinite))
    assert.ok(indices.length > 0 && indices.length % 3 === 0)
    assert.ok(mesh.brep_faces.every(({ first, last }) => first >= 0 && first <= last && last < indices.length / 3))

    // Opposite uses of the same physical edge can have distinct indices along a crease.
    // Quantize only for matching those uses, well below the thickness of the smallest feature.
    const keys = Array.from({ length: points.length / 3 }, (_, i) =>
        points
            .slice(i * 3, i * 3 + 3)
            .map((value) => Math.round(value * 1e5))
            .join(',')
    )
    const unpaired = new Set()
    for (let i = 0; i < indices.length; i += 3) {
        for (let j = 0; j < 3; j++) {
            const start = keys[indices[i + j]]
            const end = keys[indices[i + ((j + 1) % 3)]]
            assert.ok(start && end && start !== end)
            if (!unpaired.delete(`${end}|${start}`)) {
                const edge = `${start}|${end}`
                assert.ok(!unpaired.has(edge))
                unpaired.add(edge)
            }
        }
    }
    assert.equal(unpaired.size, 0)
}

test('BREP demo generates reproducible assemblies with closed solids at every occurrence', async () => {
    const models = brepModels()
    assert.deepEqual(models, brepModels())
    const counts = new Map([
        ['radial-engine.brep', 196],
        ['gyroscope.brep', 96],
        ['compressor-rotor.brep', 60]
    ])
    assert.deepEqual(models.map(({ file }) => file).sort(), [...counts.keys()].sort())
    for (const { file, data } of models) {
        const bytes = new TextEncoder().encode(data)
        const result = await ReadFile('brep', bytes.buffer, { fileName: file })
        assert.equal(result.success, true, file)
        assert.equal(result.meshes.length, counts.get(file), file)
        assert.deepEqual(
            result.root.meshes,
            result.meshes.map((_, index) => index)
        )
        for (const mesh of result.meshes) {
            assertClosedSolid(mesh)
        }
    }
})
