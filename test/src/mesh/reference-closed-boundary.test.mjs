import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { ReplayBoundaryTriangles } from '../../../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import { ReplayStateExport } from '../../../src/mesh/sampler/bspline/polygons/node-incidence.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

test('private planar triangulation preserves element order before and after frontier adjustment', async (t) => {
    const referenceModule = REFERENCE_DIAGNOSTIC_MODULE
    const referenceBuild = await createRequire(import.meta.url)(referenceModule)({ print: () => {}, printErr: () => {} })
    const square = [[0, 0], [9, 0], [9, 9], [0, 9]]
    const hole = [[3, 6], [6, 6], [6, 3], [3, 3]]
    const concave = [[0, 0], [9, 0], [9, 8], [6, 8], [5, 1], [4, 8], [0, 8]]
    const fixtures = [
        createPlanarWireFixture(square.map((point) => [...point, 0]), [[0, 1, 2, 3]]),
        createPlanarWireFixture(square.slice(0, 3).map((point) => [...point, 0]), [[0, 1, 2]], { reverseLineCurves: true }),
        createPlanarWireFixture([...square, ...hole].map((point) => [...point, 0]), [[0, 1, 2, 3], [4, 5, 6, 7]]),
        createPlanarWireFixture(concave.map((point) => [...point, 0]), [[0, 1, 2, 3, 4, 5, 6]])
    ]
    const snapshots = []
    const exportClosed = ReplayStateExport.exportClosedBoundary
    t.mock.method(ReplayStateExport, 'exportClosedBoundary', (state, firstSuperIndex) => {
        const before = ReplayStateExport.exportFlatTriangulation(state)
        const result = exportClosed(state, firstSuperIndex)
        snapshots.push({ before, result })
        return result
    })
    for (const { bytes, faceId } of fixtures) {
        const reference = referenceBuild.ReadStepFileWithTrace(bytes, null, { faceIds: [faceId], traceOnly: true })
        assert.equal(reference.success, true)
        const face = reference.trace.faces[0]
        const actual = await ReadStepFile(bytes, null)
        assert.equal(actual.success, true)
        assert.equal(snapshots.length, 1)
        const { before, result } = snapshots.pop()
        assert.deepEqual(before.indices, face.preFrontierAdjustTriangles)
        assert.deepEqual(result, { indices: face.frontierTriangles, triangleOrders: face.frontierTriangleElementIds })
    }
})

/**
 * Compares a disposable private boundary with a fully repaired public replay graph.
 * @param {number[][][]} loops Directed wire coordinates in allocation order.
 * @param {number[][]} [fixed=[]] Additional fixed internal links by node ID.
 * @returns {boolean} Whether the private builder could discard the graph before repair.
 */
function compareBoundary(loops, fixed = []) {
    const points = loops.flat()
    let start = 0
    const frontier = loops.flatMap((loop) => {
        const links = loop.map((unused, index) => [start + index, start + ((index + 1) % loop.length)])
        start += loop.length
        return links
    })
    const options = { constraintEdges: [...frontier, ...fixed], constraintBoundaryEdges: frontier, boundaryInsertionOrder: 'sum' }
    const full = ReplayBoundaryTriangles.buildBaseTriangulation(points, points, options)
    const actual = ReplayBoundaryTriangles.buildPrivateBaseTriangulation(points, points, options, true, 'boundary')
    const stream = actual.completedBoundary ?? ReplayStateExport.exportFlatTriangulation(actual.replayState)
    assert.deepEqual(stream, { indices: full.triangles.flat(), triangleOrders: full.triangleOrders })
    return Boolean(actual.completedBoundary)
}

test('link incidence proves closure independently for holes, disconnected wires and concave material', () => {
    const square = [[0, 0], [9, 0], [9, 9], [0, 9]]
    const hole = [[3, 6], [6, 6], [6, 3], [3, 3]]
    assert.ok(compareBoundary([square, hole]))
    assert.ok(compareBoundary([square, square.map(([x, y]) => [x + 19, y])]))
    assert.ok(compareBoundary([[[0, 0], [9, 0], [9, 8], [6, 8], [5, 1], [4, 8], [0, 8]]]))
    assert.equal(compareBoundary([square.slice().reverse()]), false)
    assert.equal(compareBoundary([square], [[0, 2]]), false)
})

test('degenerate wires retain reference repair instead of exporting an open frontier', () => {
    const wires = [
        [[0, 0], [1, 0], [2, 0], [3, 0]],
        [[0, 0], [1, 0], [1, 0], [1, 1], [0, 1]],
        [[0, 0], [1, 1], [1, 0], [0, 1]],
        [[0, 0], [1e-14, 0], [1, 0], [1, 1], [0, 1]]
    ]
    for (const wire of wires) {
        assert.equal(compareBoundary([wire]), false)
    }
})

test('the initial Watson star preserves hash map bucket wrap and packed element traversal', () => {
    // With 99 frontier links, the three new auxiliary links cross the first 101-bucket capacity.
    // The longer ellipse generates enough elements to exercise packed-map rehash history.
    for (const count of [99, 489]) {
        const loop = Array.from({ length: count }, (unused, index) => {
            const angle = (index * 2 * Math.PI) / count
            return [2 * Math.cos(angle), Math.sin(angle)]
        })
        assert.ok(compareBoundary([loop]))
    }
})
