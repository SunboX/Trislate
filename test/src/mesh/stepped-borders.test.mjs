import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { BsplineSeamComposition } from '../../../src/mesh/sampler/bspline/missing-seam.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }

/**
 * Imports a face and compares it with its measures.
 * @param {{bytes: Uint8Array, area: number, border: number}} face STEP file with the size of its face.
 * @param {string} name Name of the case.
 * @param {object|null} parameters Import settings.
 * @returns {Promise<{positions: number[][], indices: number[]}>} Nodes and triangles.
 */
async function assertFace({ bytes, area, border }, name, parameters) {
    const { meshes } = await ReadStepFile(bytes, parameters)
    const mesh = MeshMeasures.ofResult({ meshes })
    const message = `${name}: ${JSON.stringify({ area, border, mesh })}`
    assert.ok(Math.abs(mesh.area - area) < 0.02 * area, message)
    assert.ok(Math.abs(mesh.border - border) < 0.03 * border, message)
    assert.ok(mesh.folded < 0.005 * area, message)
    const [{ attributes, index }] = meshes
    const positions = Array.from({ length: attributes.position.array.length / 3 }, (unused, node) =>
        attributes.position.array.slice(3 * node, 3 * node + 3)
    )
    return { positions, indices: index.array }
}

test('borders around a closed spline surface get no more nodes than on the surface that it describes', async () => {
    for (const shape of ['cylinder', 'cone', 'sphere', 'torus']) {
        for (const turn of [0, 3]) {
            const [plain, spline] = [shape, `spline ${shape}`].map((support) =>
                WireCombinations.step(support, 'band with steps', { teeth: 12, turn })
            )
            const sides = MeshMeasures.ofResult(await ReadStepFile(plain.bytes, null)).borderSides
            const splineSides = MeshMeasures.ofResult(await ReadStepFile(spline.bytes, null)).borderSides
            // Each border ends one turn beside its start. A line between these two places would seem to cross all teeth.
            assert.ok(sides > 0 && splineSides < 1.2 * sides, `${shape}, start ${turn}: ${splineSides} instead of ${sides}`)
        }
    }
})

test('a step on the seam line of a spline surface bounds the end on which the face lies', () => {
    for (const support of ['spline cylinder', 'spline cone', 'spline sphere']) {
        // The borders have a rising and a falling step at the seam, or none.
        for (const [start, steps] of [
            [0.4, 1],
            [-0.6, 1],
            [0, 0]
        ]) {
            const { bytes } = WireCombinations.step(support, 'band with steps', { teeth: 5, start })
            const [{ face, surface, settings }] = transferFaces(bytes)
            const [wire] = BsplineSeamComposition.compose(face, surface, settings)
            const pieces = wire.healedEdgeSampleChains.map(({ samples }) => samples.map(({ uv }) => uv))
            pieces.forEach((piece, index) => {
                const [following] = pieces[(index + 1) % pieces.length]
                assert.ok(Math.hypot(...piece.at(-1).map((value, axis) => value - following[axis])) < 1e-9, 'The pieces are connected')
            })
            for (const [index, end] of wire.adaptorBounds[0].entries()) {
                const heights = pieces
                    .filter((piece) => piece.every(([u]) => Math.abs(u - end) < 1e-9))
                    .map((piece) => [piece[0][1], piece.at(-1)[1]])
                // Besides the seam, one of the two steps. Both run downwards at the first end and upwards at the last one.
                assert.equal(heights.length, 1 + steps, `${support}, start ${start}`)
                assert.ok(heights.every(([from, to]) => (index === 0 ? to < from : to > from)))
            }
        }
    }
})

test('a complete circle that starts on the seam line of a spline surface leads from one end to the other', () => {
    for (const support of ['spline cylinder', 'spline cone', 'spline sphere']) {
        for (const start of [0, 0.4, 3]) {
            for (const sameSense of [true, false]) {
                const { bytes } = WireCombinations.build(support, 'band', { start, sameSense })
                const [{ face, surface, settings }] = transferFaces(bytes)
                const [wire] = BsplineSeamComposition.compose(face, surface, settings)
                const pieces = wire.healedEdgeSampleChains.map(({ samples }) => samples.map(({ uv }) => uv))
                pieces.forEach((piece, index) => {
                    const [following] = pieces[(index + 1) % pieces.length]
                    const gap = Math.hypot(...piece.at(-1).map((value, axis) => value - following[axis]))
                    assert.ok(gap < 1e-9, `${support}, start ${start}: gap of ${gap}`)
                })
            }
        }
    }
})

test('a border can end at another vertex than it starts from, at the same place', async () => {
    for (const support of ['cylinder', 'cone', 'sphere', 'torus', 'spline cylinder', 'spline sphere']) {
        for (const teeth of [2, 5]) {
            const face = WireCombinations.step(support, 'band with steps', { teeth, isSeparate: true })
            const vertices = new TextDecoder().decode(face.bytes).match(/VERTEX_POINT/g).length
            assert.equal(vertices, 2 * (5 * teeth + 1), 'Each border has one vertex more than edges')
            await assertFace(face, `${support}, ${teeth} teeth`, null)
        }
    }
})

test('a cone reaches to its tip when its border consists of straight lines', async () => {
    const [height, angle, sides] = [5, 0.5, 5]
    const radius = height * Math.tan(angle)
    for (const [shift, sameSense] of [
        [0, true],
        [2, false]
    ]) {
        const file = new GeneratedStepFaces()
        const corners = Array.from({ length: sides }, (unused, index) => {
            const at = (2 * Math.PI * (index + shift)) / sides
            return [radius * Math.cos(at), radius * Math.sin(at), height]
        })
        // Only the ends of the lines lie on the cone.
        const lines = corners.map((corner, index) => [file.line(corner, corners[(index + 1) % sides]), true])
        const wire = sameSense ? lines : GeneratedStepFaces.reverse(lines)
        file.face(file.add(`CONICAL_SURFACE('',${file.placement()},0.,${angle})`), [wire], { sameSense })
        const side = 2 * radius * Math.sin(Math.PI / sides)
        const area = 0.5 * sides * side * Math.hypot(height, radius * Math.cos(Math.PI / sides))
        const face = { bytes: file.bytes(), area, border: sides * side }
        for (const parameters of [null, fine]) {
            await assertFace(face, `start ${shift}, ${sameSense}`, parameters)
        }
    }
})
