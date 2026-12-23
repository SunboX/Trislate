import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

test('contractible cylinder trims retain reference wire repair, physical allocation and ordered triangles in every unit', async () => {
    const reference = await require(REFERENCE_MODULE)()
    for (const splineRails of [false, true]) {
        for (const rotated of [false, true]) {
            const bytes = buildSeparateCircularCylinderFixture({
                radius: 3.7,
                height: 6.9,
                faceSameSense: rotated,
                rotated,
                includeCircularBounds: false,
                holes: [{ startAngle: 0.24, endAngle: 2.63, lower: 0.7, upper: 5.4, splineRails }]
            })
            for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                const parameters = { linearUnit }
                const expected = reference.ReadStepFile(bytes, parameters)
                const actual = await ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.equal(actual.success, true)
                assert.equal(actual.meshes.length, expected.meshes.length)
                assertOrderedReferenceMesh(actual.meshes[0], expected.meshes[0])
            }
        }
    }
})

/** Compares all retained nodes and the exact triangle stream without assuming a public vertex numbering. */
function assertOrderedReferenceMesh(actual, expected) {
    const points = actual.attributes.position.array
    const referencePoints = expected.attributes.position.array
    assert.equal(points.length, referencePoints.length, 'Reference retained node count')
    const mapping = []
    for (let node = 0; node < points.length / 3; node += 1) {
        let nearest = -1
        let distance = Infinity
        for (let candidate = 0; candidate < referencePoints.length / 3; candidate += 1) {
            const delta = Math.hypot(...[0, 1, 2].map((axis) => points[node * 3 + axis] - referencePoints[candidate * 3 + axis]))
            if (delta < distance) {
                distance = delta
                nearest = candidate
            }
        }
        assert.ok(distance < 1e-9, `Reference retained point distance ${distance}`)
        mapping.push(nearest)
        for (let axis = 0; axis < 3; axis += 1) {
            assert.ok(
                Math.fround(actual.attributes.normal.array[node * 3 + axis]) ===
                    Math.fround(expected.attributes.normal.array[nearest * 3 + axis]),
                'Reference Float32 normal component'
            )
        }
    }
    assert.equal(new Set(mapping).size, mapping.length, 'Distinct reference retained nodes')
    assert.deepEqual(actual.index.array.map((node) => mapping[node]), expected.index.array, 'Reference ordered triangle stream')
}

for (const radius of [1.3, 4.7]) {
    test(`transferred circular polygons preserve reference rendered attributes at radius ${radius}`, async () => {
        const reference = await require(REFERENCE_MODULE)()
        for (const scale of [0.31, 3.1]) {
            for (const rotated of [false, true]) {
                const bytes = buildSeparateCircularCylinderFixture({
                    radius,
                    scale,
                    rotated,
                    height: 6.9,
                    includeCircularBounds: false,
                    faceSameSense: rotated,
                    holes: [{ startAngle: 0.24, endAngle: 2.63, lower: 0.7, upper: 5.4 }]
                })
                for (const linearUnit of ['millimeter', 'inch', 'foot']) {
                    const parameters = { linearUnit }
                    const expected = reference.ReadStepFile(bytes, parameters)
                    const actual = await ReadStepFile(bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                    assert.equal(comparison.equal, true, JSON.stringify({ radius, scale, rotated, linearUnit, comparison }))
                }
            }
        }
    })
}
