import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { TurnedSolids } from '../helpers/turned-solids.mjs'

const TAU = 2 * Math.PI
const settings = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
/** @type {Record<string, number>} Units of the result with their size in millimetres. */
const units = { millimeter: 1, inch: 25.4, meter: 1000 }
/** @type {import('../helpers/turned-solids.mjs').SolidNotation[]} Parts of a body, and what closes its faces after a whole turn. */
const parts = [
    {},
    { border: 'seam', start: 0.7 },
    { border: 'point' },
    { sector: 1.6, start: 0.4 },
    { sector: 4.6, start: 5.5 },
    { sector: TAU - 0.05, start: 2 }
]
/** @type {import('../helpers/turned-solids.mjs').SolidNotation[]} Other notations of the same shape. */
const notations = [
    { axis: -1, isTrimmed: true },
    { directions: [-1], isTrimmed: true },
    { axis: -1, directions: [-1], isTrimmed: true },
    { phase: 2.5, isTrimmed: true },
    { axis: -1, phase: 1, isTrimmed: true }
]

/**
 * Imports a solid and checks that it is closed, looks outwards and has the right size.
 * @param {string} name Shape.
 * @param {import('../helpers/turned-solids.mjs').SolidNotation} notation Notation in the file.
 * @param {object} [options=settings] Import settings.
 * @returns {Promise<{result: object, triangles: number}>} Import result with its number of triangles.
 */
async function importSolid(name, notation, options = settings) {
    const { bytes, area, volume } = TurnedSolids.build(name, notation)
    const result = await ReadStepFile(bytes, options)
    for (const { attributes } of result.meshes) {
        attributes.position.array.forEach((value, index, array) => (array[index] = value * (units[options.linearUnit] ?? 1)))
    }
    const mesh = MeshMeasures.ofResult(result)
    const message = `${name}: ${JSON.stringify({ ...notation, ...options, area, volume, mesh })}`
    assert.equal(mesh.borderSides, 0, message)
    // Triangles without an area can end in a tip. Rounding decides to which side they look.
    assert.ok(mesh.folded < 1e-3 * area, message)
    assert.ok(Math.abs(mesh.area / area - 1) < 0.03, message)
    assert.ok(Math.abs(mesh.volume / volume - 1) < 0.03, message)
    return { result, triangles: result.meshes.reduce((sum, { index }) => sum + index.array.length / 3, 0) }
}

/**
 * Counts the different places of the nodes in each face.
 * @param {object} mesh Mesh of an import result.
 * @returns {{triangles: number, places: number}[]} Number of places of each face, and of its triangles that have three different corners.
 */
function countPlaces({ attributes, index, brep_faces: faces }) {
    return faces.map(({ first, last }) => {
        const corners = Array.from(index.array.slice(3 * first, 3 * last + 3), (node) =>
            attributes.position.array.slice(3 * node, 3 * node + 3).join()
        )
        const triangles = Array.from({ length: last - first + 1 }, (unused, triangle) => corners.slice(3 * triangle, 3 * triangle + 3))
        return { triangles: triangles.filter((places) => new Set(places).size === 3).length, places: new Set(corners).size }
    })
}

for (const name of TurnedSolids.tipped) {
    test(`a body that reaches its axis is closed, whatever part of it the file contains: ${name}`, async () => {
        for (const part of parts) {
            await importSolid(name, part)
            await importSolid(name, { ...part, isNative: true })
        }
    })

    test(`a body that reaches its axis is closed, whichever way its curves run: ${name}`, async () => {
        for (const notation of notations) {
            await importSolid(name, { ...notation, arcs: [2, 1], start: 1.1, offset: 0.9 })
            await importSolid(name, { ...notation, sector: 3, start: 4 })
        }
    })

    test(`a body that reaches its axis is closed when its edges are copies of whole turned curves: ${name}`, async () => {
        for (const part of [{ border: 'seam' }, { border: 'seam', start: 0.7 }, { sector: 1.6, start: 0.4 }, { sector: Math.PI }]) {
            for (const [axis, direction, phase] of [
                [1, 1, 0],
                [1, -1, 4],
                [-1, 1, 2.5],
                [-1, -1, 0]
            ]) {
                await importSolid(name, { ...part, axis, directions: [direction], phase, hasCopies: true })
            }
        }
    })

    test(`a body that reaches its axis has the same fineness in every unit: ${name}`, async () => {
        const counts = []
        for (const linearUnit of Object.keys(units)) {
            const options = { linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0015, angularDeflection: 0.3 }
            const { triangles } = await importSolid(name, { sector: 4, start: 5 }, options)
            counts.push(triangles)
        }
        // The smallest distances that count are the same number in every unit, so a few nodes more or less remain.
        assert.ok(Math.max(...counts) < 1.2 * Math.min(...counts), counts.join())
    })
}

test('a cone is a fan of triangles from its tip to the nodes of its rim', async () => {
    for (const linearUnit of Object.keys(units)) {
        for (const linearDeflection of [0.0002, 0.001, 0.005]) {
            const options = { linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection, angularDeflection: 0.5 }
            for (const [name, cones] of [
                ['cone', [1]],
                ['cone on its tip', [0]],
                ['double cone', [0, 1]]
            ]) {
                for (const notation of [
                    {},
                    { axis: -1, start: 2 },
                    { directions: [-1], arcs: [2, 1], offset: 0.9 },
                    { border: 'seam' },
                    { sector: 2.5 }
                ]) {
                    const { result } = await importSolid(name, notation, options)
                    // Every side of the rim belongs to one triangle. A whole rim has as many nodes as sides, a part of it has one more.
                    const others = notation.sector ? 2 : 1
                    const faces = countPlaces(result.meshes[0])
                    for (const cone of cones) {
                        assert.equal(
                            faces[cone].triangles,
                            faces[cone].places - others,
                            `${name}: ${JSON.stringify({ ...notation, ...options, faces })}`
                        )
                    }
                }
            }
        }
    }
})

test('a body stays closed when the file places its tips slightly beside the axis', async () => {
    for (const name of TurnedSolids.tipped) {
        // One of the edges at such a tip ends beyond the axis, at the opposite angle.
        for (const notation of [{}, { sector: 2.5, start: 5 }, { sector: 5, start: 1, isNative: true }]) {
            for (const linearUnit of ['millimeter', 'inch']) {
                const options = { linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.003, angularDeflection: 0.5 }
                const { triangles: expected } = await importSolid(name, notation, options)
                for (const distance of [1e-6, 5e-6, 1e-4]) {
                    /** @type {(point: number[]) => number[]} Moves the vertices on the axis. */
                    const placeVertex = ([x, y, z]) => (Math.hypot(x, y) === 0 ? [x + 0.8 * distance, y - 0.6 * distance, z] : [x, y, z])
                    const { triangles } = await importSolid(name, { ...notation, placeVertex }, options)
                    // The nodes inside of the faces depend on the parameter curves, which differ. Their number stays reasonable.
                    assert.ok(
                        triangles < 2 * expected,
                        `${name}: ${JSON.stringify({ ...notation, linearUnit, distance, triangles, expected })}`
                    )
                }
            }
        }
    }
})
