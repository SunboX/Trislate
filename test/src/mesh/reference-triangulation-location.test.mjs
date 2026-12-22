import { WorkingPoint } from '../../../src/mesh/sampler/geometry/working-point.mjs'
import { MeshGroupWriter } from '../../../src/mesh/serialization/group.mjs'
import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { StoredTriangulationLocation } from '../../../src/mesh/placement/triangulation-location.mjs'
import { exportTriangulationNormals } from '../helpers/triangulation-normals.mjs'
import { cloneStoredTriangulation } from '../../../src/serialize/triangulation-export.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referencePromise = createRequire(import.meta.url)(
    REFERENCE_DIAGNOSTIC_MODULE
)({ print() {}, printErr() {} })

test('stored triangulation points and normals preserve face placement arithmetic', async () => {
    const reference = await referencePromise
    for (const angle of [0, 0.37, 1.17]) {
        for (const translation of [[0, 0, 0], [0.0037, -0.17, 2.99], [17.31, -23.7, 11.9]]) {
            for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
                for (const height of [1e-16, 0.17]) {
                    const cosine = Math.cos(angle)
                    const sine = Math.sin(angle)
                    const matrix = [
                        [cosine, -sine, 0, translation[0] * scale],
                        [sine, cosine, 0, translation[1] * scale],
                        [0, 0, 1, translation[2] * scale],
                        [0, 0, 0, 1]
                    ]
                    const points = [[0.13, 0.27, 0], [1.17, 0.27, height], [1.17, 1.43, 0], [0.13, 1.43, -height]]
                        .map((point) => point.map((value) => value * scale))
                    const indices = [0, 1, 2, 0, 2, 3]
                    const expected = reference.TraceTriangulationLocation({ matrix, points, indices })
                    assert.equal(expected.success, true)
                    const actual = new StoredTriangulationLocation(expected.matrix).points(points)
                    assert.deepEqual(actual, expected.points, 'Reference stored local node coordinates')
                    assert.deepEqual(exportTriangulationNormals(actual, indices), expected.normals, 'Reference float area normals')
                }
            }
        }
    }
})

test('serialized positions export reference stored nodes through the occurrence location', async () => {
    const reference = await referencePromise
    for (const angle of [0, 0.37, 1.17]) {
        for (const translation of [[0.0037, -0.17, -0.05], [17.31, -23.7, 11.9]]) {
            for (const scale of [1, 1 / 25.4, 1 / 304.8]) {
                const cosine = Math.cos(angle)
                const sine = Math.sin(angle)
                const matrix = [
                    [cosine, 0, sine, translation[0] * scale],
                    [0, 1, 0, translation[1] * scale],
                    [-sine, 0, cosine, translation[2] * scale],
                    [0, 0, 0, 1]
                ]
                const positions = [[0.13, 0.27, 0.05], [1.17, 0.27, 0.05], [1.17, 1.43, 0.22], [0.13, 1.43, -0.12]]
                const workingPositions = positions.map((point) => point.map((value) => value * scale))
                const indices = [0, 1, 2, 0, 2, 3]
                const expected = reference.TraceTriangulationLocation({ matrix, points: workingPositions, indices })
                assert.equal(expected.success, true)
                const occurrence = expected.matrix.map((row, axis) => row.map((value, column) =>
                    axis < 3 && column === 3 ? value / scale : value))
                const actual = MeshGroupWriter.write([{
                    face: { sameSense: true },
                    sample: {
                        positions, workingUnitPositions: workingPositions, indices,
                        normals: positions.map(() => [0, 0, 1]), preserveVertices: true
                    }
                }], {
                    name: 'generated', matrix: occurrence, positionScale: scale,
                    meshingSettings: { triangulationWorkingLocation: expected.matrix }
                })
                assert.deepEqual(actual.attributes.position.array, expected.exportedPoints.flat(),
                    JSON.stringify({ angle, translation, scale }))
                assert.deepEqual(actual.index.array, indices)
            }
        }
    }
})

test('identity face mesh attachment uses exact curve registrations before sampler and local working nodes', async () => {
    const reference = await referencePromise
    const matrix = AffineTransform.identity()
    const otherLocation = AffineTransform.identity()
    otherLocation[0][1] = -0
    const indices = [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]
    for (const scale of [1, 1 / 25.4]) {
        const positions = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0.5, 0.5, 0.25]]
        const points = positions.map((point) => point.map((value) => value * scale))
        points[0][2] = 0.04 * scale
        points[1][2] = -0.07 * scale
        points[2][2] = 0.11 * scale
        const expected = reference.TraceTriangulationLocation({ matrix, placementForm: 0, points, indices })
        assert.equal(expected.success, true)

        // The second registration has a different signed zero, the fourth point
        // has changed and the fifth belongs to another working unit.
        const stale = [12, 21, 33]
        WorkingPoint.retain(positions[0], stale, scale, points[0], matrix)
        WorkingPoint.retain(positions[1], stale, scale, stale, otherLocation)
        WorkingPoint.retain(positions[2], points[2], scale)
        positions[3][0] = 2
        WorkingPoint.retain(positions[3], stale, scale, stale, matrix)
        positions[3][0] = 0
        WorkingPoint.retain(positions[4], stale, scale * 2, stale, matrix)
        const sample = { positions, indices, workingUnitPositions: [stale, points[1]], preserveVertices: true }
        const mesh = MeshGroupWriter.write([{ face: {}, sample }], {
            name: 'identity',
            matrix,
            storedWorkingMatrix: matrix,
            meshingSettings: { triangulationWorkingLocation: matrix },
            positionScale: scale,
            retainTriangulation: true,
            deferOccurrenceAttributes: true
        })
        const stored = mesh.sourceTriangulation.faces[0]
        assert.deepEqual(stored.positions, expected.points)
        assert.deepEqual(stored.normals, expected.normals)
        assert.deepEqual(mesh.index.array, indices)
        stored.positions[0].fill(42)
        stored.positions[2].fill(42)
        assert.deepEqual(WorkingPoint.readRegistered(positions[0], scale, matrix), points[0])
        assert.deepEqual(WorkingPoint.read(positions[2], scale), points[2])
    }
})

test('the final occurrence exports stored nodes and normals once for forward, empty and reversed faces', async () => {
    const reference = await referencePromise
    for (const angle of [0, 0.37, -1.17]) {
        const c = Math.cos(angle), s = Math.sin(angle)
        const matrix = [[c, -s, 0, 2.76], [s, c, 0, -0.037], [0, 0, 1, 1.25], [0, 0, 0, 1]]
        const points = [[-0, 0, 0.3], [1.7, 0, 0.2], [1.4, 0.9, 0.4], [0, 0.4, -0.2]]
        const indices = [0, 1, 2, 0, 2, 3]
        const forward = reference.TraceTriangulationLocation({ matrix, points, indices })
        const backward = reference.TraceTriangulationLocation({ matrix, points, indices, reversed: true })
        assert.equal(forward.success, true)
        assert.equal(backward.success, true)
        const sample = { positions: points, indices, normals: points.map(() => [0, 0, 1]), preserveVertices: true }
        const mesh = MeshGroupWriter.write([
            { face: { sameSense: true }, sample },
            { face: {}, sample: { positions: [], normals: [], indices: [] } },
            { face: { sameSense: false }, sample: { ...sample, indices: [0, 2, 1, 0, 3, 2] } }
        ], {
            matrix: forward.matrix, storedWorkingMatrix: forward.matrix, placementTransformForm: forward.transformForm,
            meshingSettings: { triangulationWorkingLocation: forward.matrix }, positionScale: 1,
            retainTriangulation: true, deferOccurrenceAttributes: true
        })
        assert.deepEqual(mesh.attributes, { position: { array: [] }, normal: { array: [] } })
        const output = cloneStoredTriangulation(mesh, mesh.sourceTriangulation, { matrix: AffineTransform.identity(), form: 0 })
        assert.deepEqual(output.attributes.position.array, [...forward.exportedPoints.flat(), ...backward.exportedPoints.flat()])
        assert.deepEqual(output.attributes.normal.array, [...forward.exportedNormals.flat(), ...backward.exportedNormals.flat()])
        assert.deepEqual(output.index.array, [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6])
        assert.deepEqual(output.brep_faces.map(({ first, last }) => [first, last]), [[0, 1], [2, 1], [2, 3]])
    }
})

test('identity occurrences copy all stored nodes and reverse only the exported directions', async () => {
    const reference = await referencePromise
    const matrix = AffineTransform.identity()
    const points = [[-0, 0, 0], [1.73, 0, 0.13], [1.17, 1.49, 0.032], [0, 1, -0.07], [3, 5, -0]]
    const indices = [0, 1, 2, 0, 2, 3]
    const forward = reference.TraceTriangulationLocation({ matrix, placementForm: 0, points, indices })
    const reversed = reference.TraceTriangulationLocation({ matrix, placementForm: 0, points, indices, reversed: true })
    assert.equal(forward.success, true)
    assert.equal(reversed.success, true)
    const positions = [...forward.exportedPoints.flat(), ...reversed.exportedPoints.flat()]
    const normals = [...forward.exportedNormals.flat(), ...reversed.exportedNormals.flat()]
    // Keep an unused final node on both faces. Its stored fallback direction also
    // passes through face normal export, including reversed signed zeros.
    const sample = { positions: points, indices, preserveVertices: true, preserveUnusedVertices: true }
    const entries = [{ face: {}, sample }, { face: { computedShellReversed: true }, sample }]
    for (const includeSurfaceNormals of [false, true]) {
        const mesh = MeshGroupWriter.write(entries, {
            matrix,
            storedWorkingMatrix: matrix,
            placementTransformForm: 0,
            meshingSettings: { triangulationWorkingLocation: matrix, includeSurfaceNormals },
            positionScale: 1,
            retainTriangulation: true,
            deferOccurrenceAttributes: true
        })
        const parent = { matrix, form: 0 }
        const first = cloneStoredTriangulation(mesh, mesh.sourceTriangulation, parent)
        assert.deepEqual(first.attributes.position.array, positions)
        assert.deepEqual(first.attributes.normal.array, normals)
        assert.deepEqual(first.attributes.surfaceNormal?.array, includeSurfaceNormals ? normals : undefined)
        assert.deepEqual(first.index.array, [0, 1, 2, 0, 2, 3, 5, 7, 6, 5, 8, 7])

        first.attributes.position.array.fill(42)
        first.attributes.normal.array.fill(42)
        const next = cloneStoredTriangulation(mesh, mesh.sourceTriangulation, parent)
        assert.deepEqual(next.attributes.position.array, positions)
        assert.deepEqual(next.attributes.normal.array, normals)
    }
})
