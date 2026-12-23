import test from 'node:test'
import assert from 'node:assert/strict'

import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildBoxFixture } from '../../helpers/box.mjs'

// Each exchange file describes a one-metre span in its declared source unit.
const sourceDimensions = [
    ['meter', 1],
    ['millimeter', 1000],
    ['centimeter', 100],
    ['convertedMillimeter', 1000],
    ['inch', 1000 / 25.4],
    ['foot', 1000 / 304.8]
]

/**
 * Computes the X span of all emitted mesh vertices.
 *
 * @param {object} result Import result returned by `ReadStepFile`.
 * @returns {number} X-axis size across all meshes.
 */
function meshXSize(result) {
    let xMin = Infinity
    let xMax = -Infinity

    for (const mesh of result.meshes ?? []) {
        for (let index = 0; index < (mesh.attributes?.position?.array?.length ?? 0); index += 3) {
            const x = mesh.attributes.position.array[index]
            xMin = Math.min(xMin, x)
            xMax = Math.max(xMax, x)
        }
    }

    return xMax - xMin
}

for (const [unit, size] of sourceDimensions) {
    test(`one metre in ${unit} source coordinates converts to every output unit`, async () => {
        const bytes = buildBoxFixture({ unit, size })
        for (const [params, expected] of [
            [{}, 1000],
            [{ linearUnit: 'millimeter' }, 1000],
            [{ linearUnit: 'centimeter' }, 100],
            [{ linearUnit: 'meter' }, 1],
            [{ linearUnit: 'inch' }, 1000 / 25.4],
            [{ linearUnit: 'foot' }, 1000 / 304.8]
        ]) {
            const result = await ReadStepFile(bytes, params)
            assert.equal(result.success, true)
            assert.ok(Math.abs(meshXSize(result) - expected) < 1e-5, JSON.stringify({ unit, params, expected, actual: meshXSize(result) }))
        }
    })
}
