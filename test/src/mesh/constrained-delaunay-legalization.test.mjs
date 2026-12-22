import { BoundaryConstraintEdges } from '../../../src/mesh/sampler/bspline/polygons/boundary-constraint-edges.mjs'
import { ReplayBoundaryTriangles } from '../../../src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'
import { ReplayTriangleGeometry } from '../../../src/mesh/sampler/bspline/polygons/replay-triangle-utils.mjs'
import { DelaunayTriangles } from '../../../src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'


const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Applies the former rebuild-and-rescan Lawson legalizer for parity comparison.
 *
 * @param {number[][]} positions Full UV position list.
 * @param {number[][]} triangles Current triangle triplets.
 * @param {number[]} triangleOrders Triangle identifiers in traversal order.
 * @param {Set<string>} constrainedEdges Stable constrained edge keys.
 * @param {number} nextTriangleOrder Next ordered triangle order id.
 * @returns {{triangles: number[][], triangleOrders: number[], nextTriangleOrder: number}} Reference legalization result.
 */
function legalizeByRebuildingAdjacency(positions, triangles, triangleOrders, constrainedEdges, nextTriangleOrder) {
    const stabilizedTriangles = triangles.map((triangle) => triangle.slice())
    const stabilizedTriangleOrders = triangleOrders.slice()
    const maxIterations = Math.max(stabilizedTriangles.length * Math.max(positions.length, 1) * 4, 1)

    for (let iteration = 0; iteration < maxIterations; iteration += 1) {
        let flipped = false
        for (const [key, entries] of ReplayTriangleGeometry.buildTriangleEdgeAdjacency(stabilizedTriangles)) {
            if (constrainedEdges.has(key) || entries.length !== 2) {
                continue
            }

            const [firstSharedIndex, secondSharedIndex] = key.split(',').map(Number)
            const firstTriangleIndex = entries[0].triangleIndex
            const secondTriangleIndex = entries[1].triangleIndex
            const firstOppositeIndex = ReplayTriangleGeometry.resolveOppositeTriangleVertex(
                stabilizedTriangles[firstTriangleIndex],
                firstSharedIndex,
                secondSharedIndex
            )
            const secondOppositeIndex = ReplayTriangleGeometry.resolveOppositeTriangleVertex(
                stabilizedTriangles[secondTriangleIndex],
                firstSharedIndex,
                secondSharedIndex
            )
            if (
                !DelaunayTriangles.shouldFlipUnconstrainedDiagonal(
                    positions[firstSharedIndex],
                    positions[secondSharedIndex],
                    positions[firstOppositeIndex],
                    positions[secondOppositeIndex]
                )
            ) {
                continue
            }

            stabilizedTriangles[firstTriangleIndex] = [firstOppositeIndex, firstSharedIndex, secondOppositeIndex]
            stabilizedTriangles[secondTriangleIndex] = [firstOppositeIndex, secondOppositeIndex, secondSharedIndex]
            flipped = true
            break
        }

        if (!flipped) {
            break
        }
    }

    return {
        triangles: stabilizedTriangles,
        triangleOrders: stabilizedTriangleOrders,
        nextTriangleOrder
    }
}

/**
 * Asserts byte-for-byte legalization parity for one focused topology.
 *
 * @param {object} fixture Focused triangulation fixture.
 * @param {number[][]} fixture.positions Full UV position list.
 * @param {number[][]} fixture.triangles Current triangle triplets.
 * @param {Set<string>} [fixture.constrainedEdges] Stable constrained edge keys.
 * @returns {void}
 */
function assertLegalizationMatchesReference({ positions, triangles, constrainedEdges = new Set() }) {
    const triangleOrders = triangles.map((unusedTriangle, triangleIndex) => 100 + triangleIndex * 7)
    const nextTriangleOrder = 509
    const originalTriangles = structuredClone(triangles)
    const expected = legalizeByRebuildingAdjacency(positions, triangles, triangleOrders, constrainedEdges, nextTriangleOrder)
    const actual = DelaunayTriangles.legalizeWithOrder(positions, triangles, triangleOrders, constrainedEdges, nextTriangleOrder)

    assert.deepEqual(actual, expected)
    assert.deepEqual(triangles, originalTriangles)
}

test('matches rebuild-and-rescan legalization across deterministic edge cases', () => {
    const latticePositions = [
        [0, 0],
        [1, 0],
        [2, 0],
        [0, 0.8],
        [1, 1.4],
        [2, 0.9],
        [0, 2],
        [1, 2],
        [2, 2]
    ]
    const latticeTriangles = [
        [0, 1, 4],
        [0, 4, 3],
        [1, 2, 5],
        [1, 5, 4],
        [3, 4, 7],
        [3, 7, 6],
        [4, 5, 8],
        [4, 8, 7]
    ]
    const cases = [
        {
            positions: [
                [0, 0],
                [3, 0],
                [2, 2],
                [0, 1]
            ],
            triangles: [
                [0, 1, 2],
                [0, 2, 3]
            ]
        },
        {
            positions: [
                [0, 0],
                [2, 0],
                [2, 2],
                [0, 1]
            ],
            triangles: [
                [0, 1, 2],
                [0, 2, 3]
            ]
        },
        {
            positions: latticePositions,
            triangles: latticeTriangles
        },
        {
            positions: [
                [0, 0],
                [2, 0],
                [2, 2],
                [0, 1]
            ],
            triangles: [
                [0, 1, 2],
                [0, 2, 3]
            ],
            constrainedEdges: new Set([BoundaryConstraintEdges.edgeKey(0, 2)])
        },
        {
            positions: [
                [0, 0],
                [1, 0],
                [0, 1]
            ],
            triangles: [[0, 1, 2]]
        },
        {
            positions: [
                [0, 0],
                [2, 0],
                [1, 1],
                [1, -1],
                [1, 2]
            ],
            triangles: [
                [0, 1, 2],
                [1, 0, 3],
                [0, 1, 4]
            ]
        }
    ]

    for (const fixture of cases) {
        assertLegalizationMatchesReference(fixture)
    }
})

test('legalizes with one mutable adjacency index instead of rebuilding inside the flip loop', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'),
        'utf8'
    )
    const startIndex = source.indexOf('static legalizeWithOrder')
    const endIndex = source.indexOf('static shouldFlipUnconstrainedDiagonal', startIndex)

    assert.ok(startIndex >= 0, 'Expected the ordered Lawson legalizer export')
    assert.ok(endIndex > startIndex, 'Expected the following Delaunay predicate export')
    const legalizerSource = source.slice(startIndex, endIndex)
    assert.match(legalizerSource, /new MutableTriangleEdgeIndex\s*\(/)
    assert.match(legalizerSource, /new DenseRankEdgeCandidateQueue\s*\(/)
    assert.match(legalizerSource, /replaceTrianglePairIndexedReusable\s*\(/)
    assert.match(legalizerSource, /candidateQueue\.upsert\s*\(/)
    assert.doesNotMatch(legalizerSource, /new RankedEdgeCandidateQueue\s*\(/)
    assert.doesNotMatch(legalizerSource, /for \(const key of affectedKeys\)/)
    assert.doesNotMatch(legalizerSource, /buildTriangleEdgeAdjacency\s*\(/)
    assert.doesNotMatch(legalizerSource, /pendingSnapshots|enqueueLegalizationCandidate|shiftLegalizationCandidate/)
})

test('insertion scans past disjoint triangles and preserves the input arrays on a miss', () => {
    const positions = [[0, 0], [1, 0], [0, 1], [3, 0], [4, 0], [3, 1], [8, 8], [3.2, 0.3]]
    const triangles = [[0, 1, 2], [3, 5, 4]]
    const triangleOrders = [17, 6]
    const constraints = new Set()
    const missed = ReplayBoundaryTriangles.insertConstrainedPointWithOrder(positions, triangles, triangleOrders, 6, constraints, 28)
    assert.strictEqual(missed.triangles, triangles)
    assert.strictEqual(missed.triangleOrders, triangleOrders)
    assert.equal(missed.nextTriangleOrder, 28)

    const inserted = ReplayBoundaryTriangles.insertConstrainedPointWithOrder(positions, triangles, triangleOrders, 7, constraints, 28)
    assert.deepEqual(inserted, {
        triangles: [[0, 1, 2], [3, 5, 7], [5, 4, 7], [4, 3, 7]],
        triangleOrders: [17, 28, 29, 30],
        nextTriangleOrder: 31
    })
})

test('builds point-insertion adjacency only after detecting one touched edge', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/boundary-triangles.mjs'),
        'utf8'
    )
    const startIndex = source.indexOf('static insertConstrainedPointWithOrder')
    const endIndex = source.indexOf('static insertReplayPoint', startIndex)

    assert.ok(startIndex >= 0 && endIndex > startIndex, 'Expected the ordered point-insertion function')
    const insertionSource = source.slice(startIndex, endIndex)
    const oneEdgeBranchIndex = insertionSource.indexOf('if (touchedEdges.length === 1)')
    const adjacencyIndex = insertionSource.indexOf('const adjacency = ReplayTriangleGeometry.buildTriangleEdgeAdjacency(triangles)')
    const adjacencyReadIndex = insertionSource.indexOf('const adjacentTriangles = adjacency.get(key)')

    assert.ok(oneEdgeBranchIndex >= 0, 'Expected the one-edge insertion branch')
    assert.ok(adjacencyIndex > oneEdgeBranchIndex, 'Adjacency must not be built for ordinary interior or missing-point insertion')
    assert.ok(adjacencyReadIndex > adjacencyIndex, 'Adjacency must be built before the one-edge neighbor lookup')
})

test('constraint replay refreshes indexed live records without key snapshot round trips', async () => {
    const source = await readFile(path.join(repoRoot, 'src/mesh/sampler/planar/constraint-recovery.mjs'), 'utf8')
    const enforceStart = source.indexOf('static #enforceConstrainedPlanarEdge')
    const enforceEnd = source.indexOf('static #recoverConstrainedPlanarEdgeStateByCavity', enforceStart)
    const flipStart = source.indexOf('static #flipFirstEdgeCrossingConstraint')
    const flipEnd = source.indexOf('static #preservesLockedAdjacentConstraintEdges', flipStart)

    assert.ok(enforceStart >= 0 && enforceEnd > enforceStart, 'Expected constrained-edge enforcement source')
    assert.ok(flipStart >= 0 && flipEnd > flipStart, 'Expected constrained-edge flip source')
    const productionSource = `${source.slice(enforceStart, enforceEnd)}\n${source.slice(flipStart, flipEnd)}`
    assert.match(productionSource, /new IndexedEdgeCandidateQueue\s*\(/)
    assert.match(productionSource, /collectRankedCrossingEdgeRecords\s*\(/)
    assert.match(productionSource, /replaceTrianglesIndexed\s*\(/)
    assert.match(productionSource, /candidateQueue\.upsert\s*\(/)
    assert.doesNotMatch(productionSource, /new RankedEdgeCandidateQueue\s*\(/)
    assert.doesNotMatch(productionSource, /edgeIndex\.get\s*\(key\)/)
    assert.doesNotMatch(productionSource, /record\.key.*record\.rank.*record\.version/)
})

test('compacts live triangulation nodes in one allocation-light indexed pass', async () => {
    const positions = [
        [0, 0],
        [1, 0],
        [2, 0],
        [0, 1],
        [1, 1],
        [2, 1]
    ]
    const triangles = [
        [4, 1, 5],
        [1, 2, 5]
    ]
    const positionRemap = {}
    const compacted = DelaunayTriangles.compactPositions(positions, triangles, positionRemap)
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/polygons/triangle-cleanup.mjs'),
        'utf8'
    )
    const start = source.indexOf('static compactPositions')
    const end = source.indexOf('/**\n     * Enqueues every non-constrained neighbor', start)
    const compactSource = source.slice(start, end)

    assert.deepEqual(compacted, {
        positions: [
            [1, 0],
            [2, 0],
            [1, 1],
            [2, 1]
        ],
        indices: [2, 0, 3, 0, 1, 3]
    })
    assert.deepEqual([...positionRemap.usedIndices], [0, 1, 1, 0, 1, 1])
    assert.deepEqual([...positionRemap.remappedIndices], [0, 0, 1, 0, 2, 3])
    assert.equal(positionRemap.isIdentity, false)
    assert.notStrictEqual(compacted.positions[0], positions[1])
    assert.doesNotMatch(compactSource, /triangles\.flat/)
    assert.match(compactSource, /new Uint8Array\(positions\.length\)/)
})
