import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { stepModels } from '../../../tools/demo/step.mjs'

/**
 * Checks the imported facets for missing walls, holes in the caps and inverted boundaries.
 * @param {import('../../../src/api/types.mjs').ImportMesh} mesh One placed solid from the gallery.
 * @returns {void}
 */
function assertClosed(mesh) {
    const positions = mesh.attributes.position.array
    const indices = mesh.index.array
    assert.ok(positions.every(Number.isFinite))
    assert.ok(indices.length > 0 && indices.length % 3 === 0)
    // Face normals split vertices at sharp edges. Compare edges by their geometric endpoints.
    const vertices = []
    for (let i = 0; i < positions.length; i += 3) {
        vertices.push(positions.slice(i, i + 3).join(','))
    }
    const edges = new Map()
    for (let i = 0; i < indices.length; i += 3) {
        const triangle = indices.slice(i, i + 3).map((index) => vertices[index])
        assert.ok(triangle.every(Boolean))
        assert.equal(new Set(triangle).size, 3)
        for (const [j, start] of triangle.entries()) {
            const end = triangle[(j + 1) % 3]
            const key = start < end ? start + '|' + end : end + '|' + start
            const uses = edges.get(key) ?? []
            uses.push(start < end)
            edges.set(key, uses)
        }
    }
    for (const [edge, uses] of edges) {
        assert.equal(uses.length, 2, `${mesh.name} must share edge ${edge} between two triangles`)
        assert.notEqual(uses[0], uses[1], `${mesh.name} must traverse edge ${edge} in opposite directions`)
    }
}

const models = stepModels()
const repeatedParts = new Map([
    ['planetary-drive.step', { part: 'Planet gear', count: 3 }],
    ['turbofan-rotor.step', { part: 'Swept blade', count: 14 }]
])

test('the STEP gallery regenerates identical named files', () => {
    assert.deepEqual(
        models.map((model) => model.file),
        [...repeatedParts.keys()]
    )
    assert.deepEqual(stepModels(), models)
})

for (const { name, file, data } of models) {
    test(`${name} imports as a coloured assembly of closed, independently placed parts`, async () => {
        const result = await ReadStepFile(new TextEncoder().encode(data), null, { recover: false })
        assert.equal(result.success, true, file)
        assert.equal(result.root.children.length, 1)
        const assembly = result.root.children[0]
        assert.equal(assembly.name, name)
        assert.equal(assembly.children.length, result.meshes.length)
        const colors = new Set()
        const placements = new Set()
        for (const [i, mesh] of result.meshes.entries()) {
            assert.deepEqual(assembly.children[i].meshes, [i])
            assert.equal(assembly.children[i].name, mesh.name)
            assertClosed(mesh)
            assert.equal(mesh.color?.length, 3)
            assert.ok(mesh.color.every((channel) => channel >= 0 && channel <= 1))
            colors.add(mesh.color.join(','))
            placements.add(mesh.name + '|' + mesh.attributes.position.array.slice(0, 3).join(','))
        }
        assert.ok(colors.size >= 4)
        assert.equal(placements.size, result.meshes.length)
        const { part, count } = repeatedParts.get(file)
        const occurrences = result.meshes.filter((mesh) => mesh.name === part)
        assert.equal(occurrences.length, count)
    })
}
