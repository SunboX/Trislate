import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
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

for (const [support, isWhole] of WireCombinations.listPerforated()) {
    test(`staggered holes leave no straight way between the borders: ${support}, ${isWhole ? 'whole surface' : 'band'}`, async () => {
        for (const sides of [1, 4]) {
            await assertFace(WireCombinations.perforate(support, isWhole, { count: 13, sides }), `Holes with ${sides} edges`)
        }
    })
}

for (const support of WireCombinations.listClosed()) {
    test(`a slot can wind around a closed surface several times: ${support}`, async () => {
        await assertFace(WireCombinations.wind(support), 'Face beside the slot')
        await assertFace(WireCombinations.wind(support, { turns: 2.3 }), 'Face beside a longer slot')
        await assertFace(WireCombinations.wind(support, { isInside: true }), 'Strip')
    })
}

for (const [support, name] of WireCombinations.list().filter(([, wires]) => wires.startsWith('band with a seam'))) {
    test(`a wire with a seam encloses its face even if the file states the wrong direction: ${support}, ${name}`, async () => {
        for (const start of [0.4, -0.6]) {
            await assertFace(WireCombinations.build(support, name, { start, isMisdirected: true }), `Start at ${start}`)
        }
    })
}

test('edges beside a closed spline surface leave most of the surface visible', async () => {
    const file = new GeneratedStepFaces()
    const [width, depth] = [2.6, 1.8]
    /**
     * Returns a pole of the surface. The poles lie on a hill over a rectangle.
     * @param {number} u Column of the pole from 0 to 2.
     * @param {number} v Row of the pole from 0 to 2.
     * @returns {number[]} XYZ position in millimetres.
     */
    const pole = (u, v) => [(u * width) / 2, (v * depth) / 2, 0.21 * (u * (2 - u) + v * (2 - v))]
    const rows = [0, 1, 2].map((u) => `(${[0, 1, 2].map((v) => file.point(pole(u, v))).join()})`)
    const knots = '(2,1,2),(2,1,2),(0.,1.,2.),(0.,1.,2.)'
    // The poles repeat, so that the surface closes in both directions. The outline of the rectangle does not lie on it.
    const surface = file.add(`B_SPLINE_SURFACE_WITH_KNOTS('',2,2,(${rows.join()}),.UNSPECIFIED.,.F.,.F.,.F.,${knots},.UNSPECIFIED.)`)
    const corners = [
        [0, 0, 0],
        [width, 0, 0],
        [width, depth, 0],
        [0, depth, 0]
    ]
    file.face(surface, [corners.map((corner, index) => file.line(corner, corners[(index + 1) % corners.length]))])
    const { area } = MeshMeasures.ofResult(await ReadStepFile(file.bytes(), fine()))
    // The hill covers the rectangle twice.
    assert.ok(area > width * depth, `${area}`)
    assert.ok(area < 3 * width * depth, `${area}`)
})
