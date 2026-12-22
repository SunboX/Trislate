import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { createRequire } from 'node:module'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { buildSegmentedRing, resolvePlate } from '../helpers/planar-plate-fixtures.mjs'
import { extractPublicFace, assertReferenceRenderedFace } from '../helpers/reference-rendered-face-parity.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'

/**
 * Computes the integrated triangle area of one sampled face.
 *
 * @param {{positions: number[][], indices: number[]}} sample Sampled face mesh.
 * @returns {number} Integrated area in document units.
 */
function computeSampleArea(sample) {
    let area = 0
    for (let index = 0; index < sample.indices.length; index += 3) {
        const first = sample.positions[sample.indices[index]]
        const second = sample.positions[sample.indices[index + 1]]
        const third = sample.positions[sample.indices[index + 2]]
        const firstToSecond = second.map((value, axis) => value - first[axis])
        const firstToThird = third.map((value, axis) => value - first[axis])
        const cross = [
            firstToSecond[1] * firstToThird[2] - firstToSecond[2] * firstToThird[1],
            firstToSecond[2] * firstToThird[0] - firstToSecond[0] * firstToThird[2],
            firstToSecond[0] * firstToThird[1] - firstToSecond[1] * firstToThird[0]
        ]
        area += Math.hypot(cross[0], cross[1], cross[2]) * 0.5
    }
    return area
}

test('uses reference edge parameter intervals for a distinct-circle planar annulus', { timeout: 60000 }, async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const [count, phase] of [
        [2, 0.24],
        [3, -0.5],
        [7, 1.3]
    ]) {
        const bytes = buildSegmentedRing(count, phase)
        const { linked, semantic } = resolvePlate(bytes)
        const {
            faces: [face],
            settings
        } = getRootFaces(linked, semantic)
        assert.equal(new Set(face.bounds[0].edges.map((edge) => edge.curve.id)).size, count)
        const sample = SurfaceSampler.sample(face, settings)
        const expected = extractPublicFace(reference.ReadStepFile(bytes, null).meshes[0], 0)
        assert.equal(sample.positions.length, expected.positions.length)
        assert.equal(sample.indices.length / 3, sample.positions.length)
        assert.ok(Math.abs(computeSampleArea(sample) - computeSampleArea(expected)) <= 1e-12)
        assertReferenceRenderedFace(sample, expected, { strictRender: true })
    }
})
