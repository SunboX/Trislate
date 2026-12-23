import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildPeriodicLatitudeBandFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { extractPublicFace } from '../helpers/reference-rendered-face-parity.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const comparisonBuild = await createRequire(import.meta.url)(REFERENCE_MODULE)()

test('independent torus latitude phases preserve physical ranges, surface cut vertices and healed wires', async (context) => {
    for (const descriptor of [
        { seam: 0, lowerSeam: Math.PI, lower: -0.8, upper: 0.6, lowerFirst: true, reverseLowerCurve: true },
        { seam: 1.2, lowerSeam: 2.7, lower: -1.1, upper: 0.3 },
        { seam: Math.PI * 1.5, lowerSeam: Math.PI, lower: 0.28, upper: Math.PI, reverseUpperCurve: true },
        { seam: 0, lowerSeam: 0, lower: -0.8, upper: 0.6, laterSharedFacePhase: Math.PI },
        { seam: 0.23, lowerSeam: 0.23, lower: -1.1, upper: 0.3, laterSharedFacePhase: 1.1 },
        { seam: 0, lowerSeam: 0, lower: -0.8, upper: 0.6, earlierSharedFacePhase: Math.PI },
        { seam: 0.23, lowerSeam: 0.23, lower: -1.1, upper: 0.3, earlierSharedFacePhase: 1.1 }
    ]) {
        for (const parameters of [null, { linearUnit: 'inch' }, { linearUnit: 'foot' }, { linearUnit: 'meter' }]) {
            await context.test(JSON.stringify({ descriptor, parameters }), async () => {
                const bytes = buildPeriodicLatitudeBandFixture(descriptor)
                const actual = await ReadStepFile(bytes, parameters)
                const expected = comparisonBuild.ReadStepFile(bytes, parameters)
                const comparison = compareReferenceResults(actual, expected, { strictRender: true })
                assert.equal(comparison.equal, true, JSON.stringify(comparison))
            })
        }
    }
})

/**
 * Extracts the samples on a shared torus latitude. Each face has its own duplicated seam
 * vertex, while the unique physical samples must coincide across the whole circle.
 * @param {number[][]} positions Positions of one face in metres.
 * @param {number} height Latitude plane in millimetres.
 * @param {number} phase Angular location of this face's seam in radians.
 * @returns {Set<string>} Exact coordinate triples of the unique latitude samples.
 */
function sharedLatitude(positions, height, phase) {
    const latitude = positions.filter((point) => Math.abs(point[2] * 1000 - height) < 1e-10)
    // The seam at π can be represented by either sign of the principal angle.
    const seam = latitude.filter(([x, y]) => Math.abs(Math.sin((Math.atan2(y, x) - phase) / 2)) < 1e-10)
    assert.equal(seam.length, 2, 'Both UV ends of this seam must remain in the triangulation')
    const unique = new Set(latitude.map((point) => point.join(',')))
    assert.ok(unique.size > 2, 'The shared latitude must contain samples between the two cuts')
    assert.equal(unique.size, latitude.length - 1)
    return unique
}

for (const descriptor of [
    { major: 4.4, minor: 1.2, seam: 0.45, lowerSeam: 0.8, lower: -0.7, upper: 0.23, laterSharedFacePhase: 2 },
    {
        major: 3.5, minor: 0.85, seam: 0, lowerSeam: 0, lower: -1.3, upper: 0.15,
        lowerFirst: true, reverseUpperCurve: true, laterSharedFacePhase: Math.PI / 2
    },
    { seam: 0, lowerSeam: 0, lower: -0.8, upper: 0.6, laterSharedFacePhase: Math.PI },
    { seam: 0.23, lowerSeam: 0.23, lower: -1.1, upper: 0.3, earlierSharedFacePhase: 1.1 }
]) {
    test(`Shared latitude keeps both pcurve ranges after the second face splits the circle ${JSON.stringify(descriptor)}`, async () => {
        const parameters = {
            linearUnit: 'meter',
            linearDeflectionType: 'bounding_box_ratio',
            linearDeflection: 0.002,
            angularDeflection: 0.25
        }
        const bytes = buildPeriodicLatitudeBandFixture(descriptor)
        const expected = comparisonBuild.ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(actual, expected)
        assert.equal(actual.meshes.length, 1)
        const [mesh] = actual.meshes
        assert.equal(mesh.brep_faces.length, 2)
        const height = (descriptor.minor ?? 1) * Math.sin(descriptor.upper)
        const phases = descriptor.earlierSharedFacePhase === undefined
            ? [descriptor.seam, descriptor.laterSharedFacePhase]
            : [descriptor.earlierSharedFacePhase, descriptor.seam]
        const [first, second] = phases.map((phase, index) => sharedLatitude(extractPublicFace(mesh, index).positions, height, phase))
        assert.deepStrictEqual(first, second)
    })
}
