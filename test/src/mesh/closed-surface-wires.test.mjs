import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

/**
 * Selects a mesh fineness that keeps all measures within one percent.
 * @param {number} [linearDeflection=0.02] Largest distance from the surface in millimetres.
 * @returns {object} Import settings.
 */
function fine(linearDeflection = 0.02) {
    return { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection: 0.2 }
}

/**
 * Imports a generated face and compares it with its measures.
 * @param {{bytes: Uint8Array, area: number, border: number}} face STEP file with one face and its expected size.
 * @param {string} name Name of the case.
 * @param {object} [parameters=fine()] Import settings.
 * @returns {Promise<number>} Number of triangles.
 */
async function assertFace({ bytes, area, border }, name, parameters = fine()) {
    const result = await ReadStepFile(bytes, parameters)
    assert.equal(result.success, true, name)
    const mesh = MeshMeasures.ofResult(result)
    const message = `${name}: ${JSON.stringify({ expected: { area, border }, mesh })}`
    assert.ok(Math.abs(mesh.area - area) < 0.01 * area, message)
    assert.ok(Math.abs(mesh.border - border) < 0.005 * border, message)
    assert.equal(mesh.folded, 0, message)
    return result.meshes.reduce((sum, { index }) => sum + index.array.length / 3, 0)
}

for (const support of WireCombinations.listClosed()) {
    test(`a slot can wind around a closed surface several times: ${support}`, async () => {
        await assertFace(WireCombinations.wind(support), 'Face beside the slot')
        await assertFace(WireCombinations.wind(support, { turns: 2.3 }), 'Face beside a longer slot')
        await assertFace(WireCombinations.wind(support, { isInside: true }), 'Strip')
    })
}
