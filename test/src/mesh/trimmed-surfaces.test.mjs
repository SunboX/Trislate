import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

/**
 * Checks the area, the border and the direction of a face.
 * @param {{bytes: Uint8Array, area: number, vector: number[], border: number}} face STEP file and measures of its face.
 * @param {string} label Description of the face.
 * @returns {Promise<void>} Settles after the check.
 */
async function assertFace({ bytes, area, vector, border }, label) {
    const measured = MeshMeasures.ofResult(await ReadStepFile(bytes, null))
    assert.ok(Math.abs(measured.area - area) < 0.02 * area, `area ${label}: ${measured.area} instead of ${area}`)
    assert.ok(Math.abs(measured.border - border) < 0.05 * border, `border ${label}: ${measured.border} instead of ${border}`)
    assert.ok(measured.folded < 0.005 * area, `folds ${label}: ${measured.folded}`)
    measured.vector.forEach((value, axis) => {
        assert.ok(Math.abs(value - vector[axis]) < 0.03 * area, `direction ${label}: ${measured.vector} instead of ${vector}`)
    })
}

for (const support of new Set(WireCombinations.list().map(([name]) => name))) {
    test(`a face on a trimmed ${support} follows the reversed directions`, async () => {
        const names = WireCombinations.list().flatMap(([other, name]) => (other === support ? [name] : []))
        for (const name of ['patch with a hole', 'band with divided edges', 'surface with a hole'].filter((entry) => names.includes(entry))) {
            for (const senses of [
                [false, true],
                [true, false],
                [false, false]
            ]) {
                const sameSense = senses[0]
                await assertFace(WireCombinations.build(support, name, { sameSense, trim: { senses } }), `${name}, ${senses}`)
            }
        }
    })
}

test('a narrow trim leaves a closed spline surface its period', async () => {
    // The profile of the torus passes its start, so the second limit lies in the next period.
    const us = [0.05, 0.38]
    const vs = [0.87, 0.24]
    for (const senses of [
        [true, true],
        [false, true],
        [true, false]
    ]) {
        for (const name of ['patch', 'patch with a hole']) {
            await assertFace(WireCombinations.build('spline torus', name, { trim: { senses, us, vs } }), `${name}, ${senses}`)
        }
    }
})
