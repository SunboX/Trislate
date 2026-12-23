import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { AnalyticLineTrimFixture } from '../helpers/analytic-line-trim-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })

for (const [description, { bytes, faceId }] of [
    ['spherical chord cap with a rejected zero-length edge', AnalyticLineTrimFixture.chordCap(2.5, Math.PI / 3, 4)],
    ['six-sided spherical chord cap', AnalyticLineTrimFixture.chordCap(7.25, Math.PI / 4, 6)],
    ['natural torus after an untransferable line vector', AnalyticLineTrimFixture.narrowTorus(3.17, 0.73)],
    ['thin torus with failed seam-crossing chords', AnalyticLineTrimFixture.narrowTorus(2.93, 0.36)],
    ['spherical chord loop with displaced meridian endpoints', AnalyticLineTrimFixture.insetTriangle(4.17, 0.68)],
    ['inset triangular loop close to the sphere surface', AnalyticLineTrimFixture.insetTriangle(5.3, 0.91)],
    ['reordered torus seam with repeated projected UVs', AnalyticLineTrimFixture.reorderedSeam(3.75, 0.875)],
    ['reordered radial seam on a slender torus', AnalyticLineTrimFixture.reorderedSeam(6.25, 0.5)]
]) {
    test(`${description} retains reference positions, normals, triangles, and unused nodes`, async () => {
        const reference = await referencePromise
        for (const parameters of [
            null,
            { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.7 },
            { linearUnit: 'inch' }
        ]) {
            const actual = await ReadStepFile(bytes, parameters)
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
            const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
            assert.equal(comparison.equal, true, JSON.stringify({ parameters, comparison }))
            if (parameters === null) {
                for (const [index, mesh] of actual.meshes.entries()) {
                    for (const attribute of ['position', 'normal']) {
                        assert.ok(
                            mesh.attributes[attribute].array.every(
                                (value, node) => value === expected.meshes[index].attributes[attribute].array[node]
                            )
                        )
                    }
                    assert.deepEqual(mesh.index.array, expected.meshes[index].index.array)
                }
            }
        }
        const transformed = buildStepFaceSubsetFixture(new TextDecoder().decode(bytes), faceId, {
            permutation: [1, 2, 0],
            translation: [7, -3, 11]
        })
        const transformedExpected = reference.ReadStepFile(transformed)
        assert.equal(transformedExpected.success, true)
        assert.ok(transformedExpected.meshes.some((mesh) => mesh.index.array.length > 0))
        const comparison = compareReferenceResults(await ReadStepFile(transformed), transformedExpected, {
            strictRender: true,
            exactAttributes: true
        })
        assert.equal(comparison.equal, true, JSON.stringify({ transformed: true, comparison }))
    })
}

test('untransferable STEP vectors preserve the natural torus across independent radii and placements', async () => {
    const reference = await referencePromise
    for (const geometry of [
        { major: 2.7, minor: 0.63, translation: [0, 0, 0] },
        { major: 6.2, minor: 1.4, permutation: [2, 0, 1], translation: [-4, 2, 8] }
    ]) {
        for (const lineVectorMagnitude of [0, 3e-9]) {
            const bytes = buildToroidalRectangleFixture({ ...geometry, linearEdges: true, lineVectorMagnitude })
            for (const parameters of [null, { linearUnit: 'inch' }]) {
                const expected = reference.ReadStepFile(bytes, parameters)
                assert.equal(expected.success, true)
                assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
                const comparison = compareReferenceResults(await ReadStepFile(bytes, parameters), expected, {
                    strictRender: true,
                    exactAttributes: true
                })
                assert.equal(comparison.equal, true, JSON.stringify({ geometry, lineVectorMagnitude, parameters, comparison }))
            }
        }
    }
})

test('line trims with singular toroidal projection retain finite renderable geometry', { timeout: 30000 }, async () => {
    const reference = await referencePromise
    for (const geometry of [
        { major: 0.7, minor: 1.2 },
        { major: 1.4, minor: 1.4, permutation: [2, 0, 1], translation: [-4, 2, 8] },
        { major: 4.1, minor: 1.2, u0: 0.17, u1: Math.PI + 0.17 }
    ]) {
        const bytes = buildToroidalRectangleFixture({ ...geometry, linearEdges: true, v0: 1.2, v1: 3.8 })
        const expected = reference.ReadStepFile(bytes)
        assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
        const actual = await ReadStepFile(bytes)
        assert.equal(actual.success, true)
        assert.ok(actual.meshes.some((mesh) => mesh.index.array.length > 0))
        for (const mesh of actual.meshes) {
            assert.ok(mesh.attributes.position.array.every(Number.isFinite))
            assert.ok(mesh.attributes.normal.array.every(Number.isFinite))
            const vertexCount = mesh.attributes.position.array.length / 3
            assert.ok(mesh.index.array.every((index) => Number.isInteger(index) && index >= 0 && index < vertexCount))
        }
    }
})

test('closed failed edge occurrences retain the reference natural toroidal domain', async () => {
    const bytes = buildToroidalRectangleFixture({ linearEdges: true, lineVectorMagnitude: 0, sharedVertex: true })
    const expected = (await referencePromise).ReadStepFile(bytes)
    const actual = await ReadStepFile(bytes)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
    assert.equal(comparison.equal, true, JSON.stringify(comparison))
})

for (const [description, { bytes }, radius] of [
    ['collapsed bilinear patch', AnalyticLineTrimFixture.collapsedPatch(3.91, 1.81), null],
    ['full polar sweep', AnalyticLineTrimFixture.polarStrip(2.46, 2 * Math.PI), 2.46],
    ['partial polar sweep', AnalyticLineTrimFixture.polarStrip(3.14, 0.61 * Math.PI), 3.14],
    ['reversed bound with duplicate pole vertices', AnalyticLineTrimFixture.invertedPole(2.13, 1.16), 2.13]
]) {
    test(`failed trim wires preserve the natural bounds of the ${description}`, async () => {
        const reference = await referencePromise
        for (const parameters of [null, { linearUnit: 'inch' }]) {
            const expected = reference.ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
            const actual = await ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
            assert.equal(comparison.equal, true, JSON.stringify({ description, parameters, comparison }))
            // Confirm that dropping the failed trim restores the entire finite support in physical units.
            const scale = parameters ? 25.4 : 1
            assert.equal(actual.meshes.length, 1)
            const [mesh] = actual.meshes
            const values = mesh.attributes.position.array
            const vertices = Array.from({ length: values.length / 3 }, (_, i) =>
                values.slice(i * 3, i * 3 + 3).map((value) => value * scale)
            )
            if (radius === null) {
                for (const x of [0, 3.91]) {
                    for (const y of [0, 1.81]) {
                        assert.ok(vertices.some(([u, v, z]) => Math.hypot(u - x, v - y, z) < 1e-10))
                    }
                }
            } else {
                assert.ok(vertices.every((point) => Math.abs(Math.hypot(...point) - radius) < 1e-10))
                for (const pole of [-radius, radius]) {
                    assert.ok(vertices.some(([, , z]) => Math.abs(z - pole) < 1e-10))
                }
            }
        }
    })
}
