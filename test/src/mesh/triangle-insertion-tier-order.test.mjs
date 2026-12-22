import { ScaledConstraintTriangulation } from '../../../src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'


const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Applies the nested-map packed-order implementation used before the indexed rewrite.
 *
 * @param {number[]} triangleOrders One-based live triangle ids.
 * @returns {Map<number, number>|null} Reference triangle-id ranks.
 */
function buildReferencePackedMapTriangleOrderRanks(triangleOrders) {
    const validOrders = triangleOrders.filter((order) => Number.isInteger(order) && order > 0)
    if (validOrders.length !== triangleOrders.length || validOrders.length === 0) {
        return null
    }

    const maxTriangleOrder = Math.max(...validOrders)
    const packedNodeCount = Math.floor((maxTriangleOrder - 1) / 32) + 1
    const bucketCount = packedNodeCount <= 101 ? 101 : 1009
    const blocksByBucket = new Map()
    for (const triangleOrder of validOrders) {
        const blockIndex = Math.floor((triangleOrder - 1) / 32)
        const bucketIndex = (blockIndex % bucketCount) + 1
        if (!blocksByBucket.has(bucketIndex)) {
            blocksByBucket.set(bucketIndex, new Map())
        }
        const bucketBlocks = blocksByBucket.get(bucketIndex)
        if (!bucketBlocks.has(blockIndex)) {
            bucketBlocks.set(blockIndex, [])
        }
        bucketBlocks.get(blockIndex).push(triangleOrder)
    }

    const ranks = new Map()
    let rank = 0
    for (const bucketIndex of [...blocksByBucket.keys()].sort((left, right) => left - right)) {
        const bucketBlocks = blocksByBucket.get(bucketIndex)
        for (const blockIndex of [...bucketBlocks.keys()].sort((left, right) => right - left)) {
            for (const triangleOrder of bucketBlocks
                .get(blockIndex)
                .slice()
                .sort((left, right) => left - right)) {
                ranks.set(triangleOrder, rank)
                rank += 1
            }
        }
    }
    return ranks
}

/**
 * Applies the allocation-heavy reference ordering used before the indexed rewrite.
 *
 * @param {{positions: number[][], indices: number[], triangleOrders?: number[]}} triangulation Triangulation payload.
 * @param {number} boundaryCount Boundary vertex count.
 * @returns {{positions: number[][], indices: number[], triangleOrders?: number[]}} Reference ordered payload.
 */
function orderReferenceTrianglesByInsertedVertexTier(triangulation, boundaryCount) {
    const positions = triangulation?.positions ?? []
    const indices = triangulation?.indices ?? []
    if (positions.length < 3 || indices.length < 6 || boundaryCount <= 0) {
        return triangulation
    }

    const orderedTriangles = []
    const triangleOrders =
        Array.isArray(triangulation?.triangleOrders) && triangulation.triangleOrders.length === indices.length / 3
            ? triangulation.triangleOrders
            : null
    const packedMapTriangleOrderRanks = triangleOrders ? ScaledConstraintTriangulation.buildPackedMapTriangleOrderRanks(triangleOrders) : null
    for (let index = 0; index < indices.length; index += 3) {
        const triangle = [indices[index], indices[index + 1], indices[index + 2]]
        const insertedVertexIndices = triangle.filter((vertexIndex) => vertexIndex >= boundaryCount)
        orderedTriangles.push({
            triangle,
            triangleOrder: triangleOrders?.[orderedTriangles.length] ?? null,
            packedMapTriangleOrderRank:
                triangleOrders && packedMapTriangleOrderRanks
                    ? (packedMapTriangleOrderRanks.get(triangleOrders[orderedTriangles.length]) ?? null)
                    : null,
            insertedVertexCount: insertedVertexIndices.length,
            newestInsertedVertexIndex: insertedVertexIndices.length > 0 ? Math.max(...insertedVertexIndices) : -1,
            originalIndex: orderedTriangles.length
        })
    }

    orderedTriangles.sort(
        (left, right) =>
            (left.packedMapTriangleOrderRank ?? Number.POSITIVE_INFINITY) -
                (right.packedMapTriangleOrderRank ?? Number.POSITIVE_INFINITY) ||
            left.insertedVertexCount - right.insertedVertexCount ||
            left.newestInsertedVertexIndex - right.newestInsertedVertexIndex ||
            left.originalIndex - right.originalIndex
    )

    return {
        ...triangulation,
        indices: orderedTriangles.flatMap((entry) => entry.triangle),
        triangleOrders: triangleOrders ? orderedTriangles.map((entry) => entry.triangleOrder) : triangulation?.triangleOrders
    }
}

test('indexed insertion-tier ordering preserves reference triangle and order traversal exactly', () => {
    const positions = Array.from({ length: 48 }, (_, index) => [index, index % 7])
    const cases = [
        {
            positions,
            indices: [0, 1, 2, 1, 5, 3, 2, 9, 8, 4, 6, 7, 10, 11, 3]
        },
        {
            positions,
            indices: [0, 1, 2, 2, 8, 3, 4, 15, 7, 6, 5, 9, 20, 3, 4, 5, 21, 22],
            triangleOrders: [65, 2, 34, 1, 96, 33]
        },
        {
            positions,
            indices: [0, 1, 2, 2, 8, 3, 4, 15, 7],
            triangleOrders: [3, -1, 2]
        }
    ]

    for (const triangulation of cases) {
        for (const boundaryCount of [3, 8, 16]) {
            assert.deepEqual(
                ScaledConstraintTriangulation.orderTrianglesByInsertedVertexTier(triangulation, boundaryCount),
                orderReferenceTrianglesByInsertedVertexTier(triangulation, boundaryCount)
            )
        }
    }
})

test('insertion-tier ordering writes indexed output without per-triangle payload objects', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'),
        'utf8'
    )
    const start = source.indexOf('static orderTrianglesByInsertedVertexTier')
    const end = source.indexOf('static buildPackedMapTriangleOrderRanks', start)
    const functionSource = source.slice(start, end)

    assert.match(functionSource, /const orderedTriangleIndexes = new Array\(triangleCount\)/)
    assert.match(functionSource, /const orderedIndices = new Array\(indices\.length\)/)
    assert.doesNotMatch(functionSource, /\.flatMap\(|triangle\.filter\(/)
})

test('indexed packed-map ranks preserve nested-map traversal across bucket collisions', () => {
    const cases = [[65, 2, 34, 1, 96, 33, 65], [1, 32, 33, 3233, 3265, 6465, 6497, 12929], [3, -1, 2], []]

    for (const triangleOrders of cases) {
        assert.deepEqual(ScaledConstraintTriangulation.buildPackedMapTriangleOrderRanks(triangleOrders), buildReferencePackedMapTriangleOrderRanks(triangleOrders))
    }
})

test('packed-map rank construction avoids nested bucket maps', async () => {
    const source = await readFile(
        path.join(repoRoot, 'src/mesh/sampler/bspline/refinement/scaled-constrained-triangulation.mjs'),
        'utf8'
    )
    const start = source.indexOf('static buildPackedMapTriangleOrderRanks')
    const end = source.indexOf('static #resolvePackedMapBucketCount', start)
    const functionSource = source.slice(start, end)

    assert.match(functionSource, /const orderedTriangleOrders = triangleOrders\.slice\(\)/)
    assert.doesNotMatch(functionSource, /blocksByBucket|validOrders = triangleOrders\.filter/)
})
