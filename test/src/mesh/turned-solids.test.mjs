import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { TurnedSolids } from '../helpers/turned-solids.mjs'

const settings = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }

/**
 * Checks that a solid is closed, looks outwards and has the right size.
 * @param {string} name Shape.
 * @param {import('../helpers/turned-solids.mjs').SolidNotation} notation Notation in the file.
 * @returns {Promise<void>} Resolves when the imported solid is right.
 */
async function assertSolid(name, notation) {
    const { bytes, area, volume } = TurnedSolids.build(name, notation)
    const mesh = MeshMeasures.ofResult(await ReadStepFile(bytes, settings))
    const message = `${name}: ${JSON.stringify({ ...notation, area, volume, mesh })}`
    assert.equal(mesh.borderSides, 0, message)
    assert.equal(mesh.folded, 0, message)
    assert.ok(Math.abs(mesh.area / area - 1) < 0.02, message)
    assert.ok(Math.abs(mesh.volume / volume - 1) < 0.02, message)
}

for (const name of TurnedSolids.names.filter((shape) => !TurnedSolids.tipped.includes(shape))) {
    test(`all faces look outwards, wherever the turned curves run: ${name}`, async () => {
        for (const axis of [1, -1]) {
            for (const directions of [[1], [-1], [1, -1]]) {
                for (const offset of [0, 0.9]) {
                    await assertSolid(name, { axis, directions, offset })
                }
            }
        }
    })

    test(`a solid is closed when its circles consist of arcs: ${name}`, async () => {
        for (const isNative of [true, false]) {
            for (const arcs of [[2], [1, 2], [3]]) {
                for (const start of [0, 1.1]) {
                    for (const [axis, isReversed] of [
                        [1, false],
                        [1, true],
                        [-1, false]
                    ]) {
                        const directions = isNative ? [1] : [1, -1]
                        await assertSolid(name, { isNative, axis, directions, arcs, start, offset: 0.9, isReversed })
                    }
                }
            }
        }
    })
}
