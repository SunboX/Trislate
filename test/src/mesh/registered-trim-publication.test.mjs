import { MeshGroupWriter } from '../../../src/mesh/serialization/group.mjs'
import { DelaunayTriangles } from '../../../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadFile } from '../../../src/api/read-file.mjs'
import { buildNaturalBsplineSurfaceFixture } from '../helpers/natural-bspline-surface-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const sourceUvs = [[0, 0], [2, 0], [0, 2], [0.5, 0.5]]
const triangles = { positions: sourceUvs, indices: [0, 1, 3, 1, 2, 3, 2, 0, 3] }
const boundary = [
    { uv: sourceUvs[0], position: [0, -0, 0.25] },
    { uv: sourceUvs[1], position: [2, 0, -0.25] },
    { uv: sourceUvs[2], position: [0, 2, 0.125] }
]
const interior = [[0.5, 0.5, 0.5]]
const placement = [[0, -1, 0, 4], [1, 0, 0, -2], [0, 0, 1, 8]]

/** Instruments the first derivative normal lookup while preserving the regular plane evaluator. */
function observedPlane() {
    let evaluations = 0
    const plane = {
        type: 'plane',
        origin: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        get zAxis() {
            evaluations += 1
            return [0, 0, 1]
        }
    }
    return { plane, evaluationCount: () => evaluations }
}

/** Sends the sampler's registered nodes through the same indexed serializer as ReadFile. */
function serialize(face, sample) {
    return MeshGroupWriter.write([{ face, sample }], { matrix: placement, name: 'surface', color: null, positionScale: 1 })
}

test('publishes registered nodes with reference winding and computes oriented normals on the stored triangulation', () => {
    for (const triangleOrientation of ['face-winding', 'parametric-winding']) {
        for (const sameSense of [true, false]) {
            const { plane, evaluationCount } = observedPlane()
            const options = { triangleOrientation, preserveVertices: true }
            const direct = DelaunayTriangles.buildTrimmedSurfacePolygonSample(plane, sameSense, boundary, triangles, interior, options)
            assert.equal(evaluationCount(), 4)
            assert.equal(direct.normals.length, direct.positions.length)
            assert.deepEqual(direct.normals[0], sameSense ? [0, 0, 1] : [-0, -0, -1])

            const indexed = DelaunayTriangles.buildTrimmedSurfacePolygonSample(plane, sameSense, boundary, triangles, interior, {
                ...options,
                indexedOutput: true
            })
            assert.equal(evaluationCount(), 4)
            assert.deepEqual(indexed.normals, [])
            assert.deepEqual(indexed.indices, direct.indices)
            assert.deepEqual(indexed.positions, direct.positions)
            assert.equal(indexed.positions[0], boundary[0].position)
            assert.equal(indexed.positions[3], interior[0])
            const mesh = serialize({ sameSense }, indexed)
            assert.deepEqual(mesh, serialize({ sameSense }, direct))
            assert.ok(mesh.attributes.normal.array.some((value, index) => index % 3 !== 2 && value !== 0))
        }
    }
})

test('evaluates unregistered interior nodes of an indexed face in the original parameter convention', () => {
    const { plane, evaluationCount } = observedPlane()
    const options = { triangleOrientation: 'face-winding', preserveVertices: true, indexedOutput: true }
    const result = DelaunayTriangles.buildTrimmedSurfacePolygonSample(plane, true, boundary, triangles, null, options)
    assert.equal(evaluationCount(), 1)
    assert.deepEqual(result.positions[3], [0.5, 0.5, 0])
    assert.equal(result.positions[1], boundary[1].position)
})

test('retains analytic local-winding normals and explicitly requested poly-triangulation normals', () => {
    for (const options of [{ triangleOrientation: 'local-normal' }, { triangleOrientation: 'face-winding', normalMode: 'poly-triangulation' }]) {
        const { plane } = observedPlane()
        const direct = DelaunayTriangles.buildTrimmedSurfacePolygonSample(plane, false, boundary, triangles, interior, options)
        const indexed = DelaunayTriangles.buildTrimmedSurfacePolygonSample(plane, false, boundary, triangles, interior, { ...options, indexedOutput: true })
        assert.equal(indexed.normals.length, 4)
        assert.deepEqual(indexed, direct)
    }
})

test('publishes complete reference results for placed, closed and open spline supports in different units', async () => {
    const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const [scale, moved, closedAxis, linearUnit, linearDeflection, angularDeflection] of [
        [0.75, false, null, 'millimeter', 0.0075, 0.38],
        [2.25, true, 0, 'inch', 0.025 / 25.4, 0.61],
        [1.75, true, 1, 'foot', 0.0175 / 304.8, 0.71]
    ]) {
        const bytes = buildNaturalBsplineSurfaceFixture(scale, moved, closedAxis)
        const params = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection }
        const actual = await ReadFile('step', bytes, params)
        const expected = reference.ReadFile('step', bytes, params)
        assert.equal(expected.success, true)
        assert.deepEqual(actual, expected)
    }
})
