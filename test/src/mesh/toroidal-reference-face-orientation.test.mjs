import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceMesh, compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { buildPeriodicLatitudeBandFixture, buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Counts triangles whose chordal normal points against the mean surface normal.
 * @param {{attributes: {position: {array: number[]}, normal: {array: number[]}}, index: {array: number[]}}} mesh Indexed torus patch.
 * @returns {number} Number of triangles that would be flipped by an independent normal check.
 */
function countOpposingChords(mesh) {
    const indices = mesh.index.array
    const positions = mesh.attributes.position.array
    const normals = mesh.attributes.normal.array
    let count = 0
    for (let i = 0; i < indices.length; i += 3) {
        const offsets = indices.slice(i, i + 3).map((vertex) => 3 * vertex)
        const [a, b, c] = offsets.map((start) => positions.slice(start, start + 3))
        const [na, nb, nc] = offsets.map((start) => normals.slice(start, start + 3))
        const chord = Vector3.cross(Vector3.subtract(b, a), Vector3.subtract(c, a))
        if (Vector3.dot(chord, Vector3.add(Vector3.add(na, nb), nc)) < 0) {
            count += 1
        }
    }
    return count
}

test('reversing a periodic torus reverses every triangle, including chords crossing the tangent plane', async () => {
    const reference = await referencePromise
    const trim = { major: 7, minor: 0.035, lower: 3.5, upper: 4.68, notch: 4.1, start: 1.2, end: 3.2, seam: 0.43 }
    const forward = buildPeriodicNotchedTorusFixture(trim)
    // Reverse both wire senses with the face so both descriptions trim the same side of each circle.
    const source = new TextDecoder().decode(buildPeriodicNotchedTorusFixture({ ...trim, sameSense: false }))
    const reversed = new TextEncoder().encode(source.replace(/(FACE_BOUND\([^;]+)\.T\./g, '$1.F.'))
    for (const linearUnit of ['millimeter', 'inch']) {
        const parameters = { linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0038, angularDeflection: 0.33 }
        const meshes = []
        for (const bytes of [forward, reversed]) {
            const expected = reference.ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            assert.equal(expected.success, true)
            assert.equal(expected.meshes.length, 1)
            assert.deepStrictEqual(actual, expected)
            assert.equal(countOpposingChords(actual.meshes[0]), 3)
            meshes.push(actual.meshes[0])
        }
        const [front, back] = meshes
        assert.deepStrictEqual(back.attributes.position, front.attributes.position)
        assert.deepStrictEqual(back.attributes.normal.array, front.attributes.normal.array.map((value) => -value))
        const winding = front.index.array.slice()
        for (let i = 0; i < winding.length; i += 3) {
            const second = winding[i + 1]
            winding[i + 1] = winding[i + 2]
            winding[i + 2] = second
        }
        assert.deepStrictEqual(back.index.array, winding)
    }
})

test('a thin notched torus keeps triangles whose 3D chords cross the local tangent plane', async () => {
    const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.045, angularDeflection: 0.41 }
    const reference = await referencePromise
    for (const major of [5, 8]) {
        const trim = { major, minor: 0.035, lower: 3.5, upper: 4.68, notch: 4.09, start: 1.2, end: 3.2, seam: 0.43 }
        const bytes = buildPeriodicNotchedTorusFixture(trim)
        const expected = reference.ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
    }
})

for (const [trim, linearUnit, rotation] of [
    [{ major: 5, minor: 1, lower: -0.41, upper: 1.45, notch: 0.55, start: 1.5, end: 2.9, seam: 0.23 }, 'millimeter', false],
    [{ major: 4, minor: 1, lower: -0.35, upper: 1.65, notch: 0.82, start: 1.1, end: 3.9, seam: 1.2 }, 'inch', true],
    [{ major: 7.2, minor: 2, lower: -0.8, upper: 1.6, notch: 1.1, start: 0.85, end: 2.9, seam: 4.1, reverseUpperCurve: true }, 'inch', false]
]) {
    test(`a notched torus keeps its oriented reference mesh at seam ${trim.seam} in ${linearUnit}`, async () => {
        const original = buildPeriodicNotchedTorusFixture(trim)
        const bytes = rotation
            ? buildStepFaceSubsetFixture(new TextDecoder().decode(original), 55, { permutation: [1, 2, 0], translation: [1.3, -2.7, 4.1] })
            : original
        const parameters = { linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0039, angularDeflection: 0.33 }
        const expected = (await referencePromise).ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
    })
}

test('shared analytic torus trims retain reference triangle winding in the public assembly mesh', async () => {
    const bytes = buildRepeatedStepInstanceFixture(buildPeriodicLatitudeBandFixture({ laterSharedFacePhase: 1.9 }), [
        { origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
        { origin: [9, 0, 2], zAxis: [1, 0, 0], xAxis: [0, 1, 0] }
    ])
    const expected = (await referencePromise).ReadStepFile(bytes, null)
    const actual = await ReadStepFile(bytes, null, {
        parallelMesh: {
            /** Retains the ordinary shared-owner inputs while meshing only the first occurrence. */
            async runMeshJobs(jobs, runJob) {
                return await Promise.all(jobs.map((job, index) => (index === 0 ? runJob(job) : { ...job, mesh: null })))
            }
        }
    })
    assert.equal(expected.success, true)
    assert.equal(actual.success, true)
    assert.equal(
        compareReferenceMesh(actual.meshes[0], expected.meshes[0]).equal,
        true,
        'Complete reference mesh metadata, positions, normals, oriented connectivity and retained nodes'
    )
})

for (const variant of [
    { major: 8, minor: 0.06, u0: Math.PI, u1: 2 * Math.PI, v0: (4 * Math.PI) / 3, v1: 1.5 * Math.PI, phase: 0 },
    { major: 11, minor: 0.1, u0: 0.2, u1: 2.8, v0: 4.2, v1: 4.71, phase: 0.4 },
    {
        major: 8,
        minor: 0.06,
        u0: Math.PI,
        u1: 2 * Math.PI,
        v0: (4 * Math.PI) / 3,
        v1: 1.5 * Math.PI,
        phase: 0,
        sameSense: false,
        permutation: [1, 2, 0]
    }
]) {
    test(`thin torus winding follows reference parametric triangles ${JSON.stringify(variant)}`, async () => {
        const bytes = buildToroidalRectangleFixture(variant)
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection: 0.06, angularDeflection: 0.5 }
        const expected = (await referencePromise).ReadStepFile(bytes, parameters)
        const actual = await ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.equal(actual.success, true)
        assert.equal(compareReferenceMesh(actual.meshes[0], expected.meshes[0]).equal, true)
    })
}

for (const descriptor of [
    { major: 8, minor: 0.06, lower: 3.6, upper: 1.5 * Math.PI, seam: 0, lowerSeam: Math.PI, lowerFirst: true },
    { major: 11, minor: 0.1, lower: 3.9, upper: 4.7, seam: 0.4, lowerSeam: 2.3, sameSense: false }
]) {
    test(`thin periodic latitude bands preserve reference winding ${JSON.stringify(descriptor)}`, async () => {
        const bytes = buildPeriodicLatitudeBandFixture(descriptor)
        for (const linearUnit of ['millimeter', 'inch', 'foot']) {
            const parameters = { linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.25 }
            const expected = (await referencePromise).ReadStepFile(bytes, parameters)
            const actual = await ReadStepFile(bytes, parameters)
            const comparison = compareReferenceResults(actual, expected, { strictRender: true })
            assert.equal(comparison.equal, true, JSON.stringify({ linearUnit, comparison }))
        }
    })
}
