import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Checks the Euler characteristic of one connected cylinder patch with contractible boundaries.
 * Ignore unused vertices because they do not belong to the triangle complex.
 *
 * @param {number[]} indices Ordered triangle vertex indices of a single face.
 * @param {number} holes Count of inner wires removed from the patch.
 * @returns {void} Throws if triangulation changed the topology.
 */
function assertPatchTopology(indices, holes) {
    const edges = new Set()
    assert.ok(indices.length > 0)
    for (let offset = 0; offset < indices.length; offset += 3) {
        for (let corner = 0; corner < 3; corner += 1) {
            const a = indices[offset + corner]
            const b = indices[offset + ((corner + 1) % 3)]
            edges.add(`${Math.min(a, b)}:${Math.max(a, b)}`)
        }
    }
    const vertices = new Set(indices).size
    assert.equal(vertices - edges.size + indices.length / 3, 1 - holes)
}

for (const { name, radius, faceSameSense, outer, openings } of [
    {
        name: 'circular rails with a rectangular opening',
        radius: 3.2,
        faceSameSense: true,
        outer: { startAngle: 0.25, endAngle: 2.9, lower: -0.8, upper: 4.7 },
        openings: [{ startAngle: 0.8, endAngle: 1.75, lower: 0.75, upper: 2.7 }]
    },
    {
        name: 'reversed patch with an opening across the periodic seam and a spline-bounded opening',
        radius: 4.3,
        faceSameSense: false,
        outer: { startAngle: -0.7, endAngle: 2, lower: -0.2, upper: 3.5 },
        openings: [
            { startAngle: -0.34, endAngle: 0.37, lower: 0.22, upper: 1.86 },
            { startAngle: 0.91, endAngle: 1.73, lower: 0.73, upper: 2.8, splineRails: true }
        ]
    }
]) {
    test(`contractible cylinder preserves the complete public mesh for ${name}`, async () => {
        // With the full latitude circles omitted, the first finite wire encloses the other wires.
        const patch = buildSeparateCircularCylinderFixture({
            radius,
            faceSameSense,
            includeCircularBounds: false,
            holes: [outer, ...openings.map((wire) => ({ ...wire, boundSameSense: false }))]
        })
        const source = new TextDecoder().decode(patch)
        const reference = await referencePromise
        for (const placement of [{}, { permutation: [1, 2, 0], translation: [3.7, -2.1, 0.9] }]) {
            const bytes = buildStepFaceSubsetFixture(source, 12, placement, { lengthPrecision: 1e-6 })
            for (const parameters of [
                null,
                { linearDeflectionType: 'absolute_value', linearDeflection: 0.03, angularDeflection: 0.6 },
                { linearUnit: 'inch' }
            ]) {
                const actual = await ReadStepFile(bytes, parameters)
                const expected = reference.ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.equal(actual.success, true)
                assert.equal(actual.meshes.length, 1)
                assert.equal(actual.meshes[0].brep_faces.length, 1)
                assertPatchTopology(actual.meshes[0].index.array, openings.length)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify({ placement, parameters, comparison }))
            }
        }
    })
}
