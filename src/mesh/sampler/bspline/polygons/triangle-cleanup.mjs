// Loading this dependency preserves initialization of the B-spline pcurve samplers.
import '../../ruled-surfaces/boundaries/wire-loop-sampling.mjs'
import { BoundaryConstraintEdges } from './boundary-constraint-edges.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { ReplayTriangleGeometry } from './replay-triangle-utils.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { TriangleRefinement } from '../../triangulation/triangle-refinement.mjs'
import { DenseRankEdgeCandidateQueue } from '../../triangulation/indexed-edge-candidate-queue.mjs'
import { MutableTriangleEdgeIndex } from '../../triangulation/mutable-triangle-edge-index.mjs'

/** Legalizes constrained triangulations and prepares their triangle output. */
export class DelaunayTriangles {
    /**
     * Removes loose free-edge triangles while preserving ordered triangle order ids.
     *
     * The cleanup step deletes specific elements from the active domain but does not renumber the
     * surviving ones. Carrying the parallel order payload keeps later face traversal stable after the
     * free-edge pruning pass.
     *
     * @param {number[][]} positions Full UV position list.
     * @param {number[][]} triangles Current triangle triplets.
     * @param {number[]} triangleOrders Ordered triangle order ids aligned with `triangles`.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @returns {{triangles: number[][], triangleOrders: number[]}} Cleaned triangle triplets plus order ids.
     * @internal
     */
    static cleanupLooseConstrainedTrianglesWithOrder(positions, triangles, triangleOrders, constrainedEdges) {
        let stabilizedTriangles = triangles.map((triangle) => triangle.slice())
        let stabilizedTriangleOrders = triangleOrders.slice()

        for (;;) {
            const adjacency = ReplayTriangleGeometry.buildTriangleEdgeAdjacency(stabilizedTriangles)
            const deletedTriangles = new Set()

            for (const [key, adjacentTriangles] of adjacency) {
                if (constrainedEdges.has(key) || adjacentTriangles.length !== 1) {
                    continue
                }

                const triangleIndex = adjacentTriangles[0].triangleIndex
                if (deletedTriangles.has(triangleIndex)) {
                    continue
                }

                const [firstIndex, secondIndex] = key.split(',').map(Number)
                const triangle = stabilizedTriangles[triangleIndex]
                const edgeSlot = triangle.findIndex(
                    (vertexIndex, index) => vertexIndex === firstIndex && triangle[(index + 1) % 3] === secondIndex
                )
                const normalizedEdgeSlot =
                    edgeSlot !== -1
                        ? edgeSlot
                        : triangle.findIndex(
                              (vertexIndex, index) => vertexIndex === secondIndex && triangle[(index + 1) % 3] === firstIndex
                          )
                if (normalizedEdgeSlot === -1) {
                    continue
                }

                let triangleIsStable = true
                for (let offset = 1; offset <= 2; offset += 1) {
                    const otherFirstIndex = triangle[(normalizedEdgeSlot + offset) % 3]
                    const otherSecondIndex = triangle[(normalizedEdgeSlot + offset + 1) % 3]
                    const otherEntries = adjacency.get(BoundaryConstraintEdges.edgeKey(otherFirstIndex, otherSecondIndex)) ?? []
                    if (otherEntries.length < 2) {
                        triangleIsStable = false
                        break
                    }
                }
                if (triangleIsStable) {
                    continue
                }

                if (
                    DelaunayTriangles.#isNodeBoundToConstrainedFrontier(
                        stabilizedTriangles,
                        adjacency,
                        constrainedEdges,
                        firstIndex,
                        key
                    ) &&
                    DelaunayTriangles.#isNodeBoundToConstrainedFrontier(stabilizedTriangles, adjacency, constrainedEdges, secondIndex, key)
                ) {
                    continue
                }

                deletedTriangles.add(triangleIndex)
            }

            if (deletedTriangles.size === 0) {
                return {
                    triangles: stabilizedTriangles,
                    triangleOrders: stabilizedTriangleOrders
                }
            }

            stabilizedTriangles = stabilizedTriangles.filter((unusedTriangle, triangleIndex) => !deletedTriangles.has(triangleIndex))
            stabilizedTriangleOrders = stabilizedTriangleOrders.filter((unusedOrder, triangleIndex) => !deletedTriangles.has(triangleIndex))
        }
    }

    /**
     * Checks node bound to constrained frontier.
     * @param {number[][]} triangles Triangles used by the operation.
     * @param {Map<string, { triangleIndex: number, edgeIndex: number }[]>} adjacency Adjacency used by the operation.
     * @param {Set<string>} constrainedEdges Constrained edges used by the operation.
     * @param {number} nodeIndex Index or identity for node.
     * @param {string} refEdgeKey Ref edge key used by the operation.
     * @returns {boolean} Whether the input meets the node bound to constrained frontier condition.
     */
    static #isNodeBoundToConstrainedFrontier(triangles, adjacency, constrainedEdges, nodeIndex, refEdgeKey) {
        const pendingEdges = [refEdgeKey]
        const visitedEdges = new Set()

        while (pendingEdges.length > 0) {
            const currentEdgeKey = pendingEdges.pop()
            if (!currentEdgeKey || visitedEdges.has(currentEdgeKey)) {
                continue
            }

            visitedEdges.add(currentEdgeKey)
            for (const entry of adjacency.get(currentEdgeKey) ?? []) {
                const triangle = triangles[entry.triangleIndex]
                for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
                    const firstIndex = triangle[edgeIndex]
                    const secondIndex = triangle[(edgeIndex + 1) % 3]
                    if (firstIndex !== nodeIndex && secondIndex !== nodeIndex) {
                        continue
                    }

                    const nextEdgeKey = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
                    if (nextEdgeKey === currentEdgeKey) {
                        continue
                    }

                    if (constrainedEdges.has(nextEdgeKey)) {
                        return true
                    }

                    pendingEdges.push(nextEdgeKey)
                }
            }
        }

        return false
    }

    /**
     * Drops unused vertices and reindexes the triangulation onto the live node set.
     *
     * Face triangulation snapshots only expose nodes still referenced by domain triangles after
     * post-insertion cleanup. Compacting the JS triangulation to that same live node set avoids
     * carrying dead vertices into later parity checks and deflection-control passes.
     *
     * @param {number[][]} positions Full UV position list.
     * @param {number[][]} triangles Current triangle triplets.
     * @param {{usedIndices?: Uint8Array, remappedIndices?: Uint32Array, retainedCount?: number, isIdentity?: boolean}|null} [positionRemap=null] Optional remap output.
     * @returns {{positions: number[][], indices: number[]}} Compacted triangulation payload.
     * @internal
     */
    static compactPositions(positions, triangles, positionRemap = null) {
        const usedIndices = new Uint8Array(positions.length)
        for (const triangle of triangles) {
            usedIndices[triangle[0]] = 1
            usedIndices[triangle[1]] = 1
            usedIndices[triangle[2]] = 1
        }
        const { compactedPositions, remappedIndices } = DelaunayTriangles.#retainUsedPositions(positions, usedIndices, positionRemap)

        const compactedIndices = new Array(triangles.length * 3)
        let compactedIndex = 0
        for (const triangle of triangles) {
            compactedIndices[compactedIndex] = remappedIndices[triangle[0]]
            compactedIndices[compactedIndex + 1] = remappedIndices[triangle[1]]
            compactedIndices[compactedIndex + 2] = remappedIndices[triangle[2]]
            compactedIndex += 3
        }

        return { positions: compactedPositions, indices: compactedIndices }
    }

    /**
     * Compacts a flat triangle index stream exactly as `compactPositions` compacts its triplets.
     * @param {number[][]} positions Full UV position list.
     * @param {number[]} indices Flat node indices, three per triangle; a trailing partial triangle is ignored.
     * @param {{usedIndices?: Uint8Array, remappedIndices?: Uint32Array, retainedCount?: number, isIdentity?: boolean}|null} [positionRemap=null] Optional remap output.
     * @returns {{positions: number[][], indices: number[]}} Compacted triangulation payload.
     * @internal
     */
    static compactFlatPositions(positions, indices, positionRemap = null) {
        const length = indices.length - (indices.length % 3)
        const usedIndices = new Uint8Array(positions.length)
        for (let index = 0; index < length; index += 1) {
            usedIndices[indices[index]] = 1
        }
        const { compactedPositions, remappedIndices } = DelaunayTriangles.#retainUsedPositions(positions, usedIndices, positionRemap)

        const compactedIndices = new Array(length)
        for (let index = 0; index < length; index += 1) {
            compactedIndices[index] = remappedIndices[indices[index]]
        }

        return { positions: compactedPositions, indices: compactedIndices }
    }

    /**
     * Copies the used positions in index order and numbers them consecutively.
     * @param {number[][]} positions Full UV position list.
     * @param {Uint8Array} usedIndices One for each position referenced by a triangle.
     * @param {{usedIndices?: Uint8Array, remappedIndices?: Uint32Array, retainedCount?: number, isIdentity?: boolean}|null} positionRemap Optional remap output, filled here.
     * @returns {{compactedPositions: number[][], remappedIndices: Uint32Array}} Copied live positions and the new index of each.
     */
    static #retainUsedPositions(positions, usedIndices, positionRemap) {
        const remappedIndices = new Uint32Array(positions.length)
        const compactedPositions = []
        let isIdentity = true
        for (let positionIndex = 0; positionIndex < positions.length; positionIndex += 1) {
            if (usedIndices[positionIndex] === 0) {
                continue
            }
            if (positionIndex !== compactedPositions.length) {
                isIdentity = false
            }
            remappedIndices[positionIndex] = compactedPositions.length
            compactedPositions.push(positions[positionIndex].slice())
        }

        if (positionRemap && typeof positionRemap === 'object') {
            positionRemap.usedIndices = usedIndices
            positionRemap.remappedIndices = remappedIndices
            positionRemap.retainedCount = compactedPositions.length
            positionRemap.isIdentity = isIdentity
        }
        return { compactedPositions, remappedIndices }
    }

    /**
     * Reports whether one triangle belongs to the replay cavity for the inserted point.
     *
     * @param {number[][]} positions Full UV position list.
     * @param {number[]} triangle Triangle triplet.
     * @param {number[]} point Inserted point.
     * @returns {boolean} `true` when the point lies inside or on the triangle circumcircle.
     * @internal
     */
    static triangleCircumcircleContainsPoint(positions, triangle, point) {
        const circumcircle = DelaunayTriangles.describeSelectionCircle2D(
            positions[triangle[0]],
            positions[triangle[1]],
            positions[triangle[2]]
        )
        if (!circumcircle) {
            return false
        }

        const distanceSquared = (point[0] - circumcircle.center[0]) ** 2 + (point[1] - circumcircle.center[1]) ** 2
        const storedRadiusSquared = circumcircle.radius * circumcircle.radius
        return (
            distanceSquared - storedRadiusSquared <=
            DelaunayTriangles.resolveCircleSelectionTolerance(distanceSquared, storedRadiusSquared)
        )
    }

    /**
     * Reads the fixed circumcircle test tolerance while its standard predicate is installed.
     * A caller-supplied predicate may depend on the squared distance for each individual circle.
     * @returns {number|null} Squared tolerance, or null when inspection must consult the individual predicate.
     */
    static circleSelectionTolerance() {
        return DelaunayTriangles.resolveCircleSelectionTolerance === DEFAULT_SELECTION_TOLERANCE
            ? CIRCLE_SELECTION_TOLERANCE
            : null
    }

    /**
     * Resolves the shot-circle selection tolerance for JS replay predicates.
     *
     * The circumcircle test stores parameter tolerance squared and compares the
     * squared distance/radius delta directly against that value.
     *
     * @param {number} distanceSquared Squared point-to-circle-center distance.
     * @param {number} radiusSquared Stored squared circle radius.
     * @returns {number} Effective selection tolerance.
     */
    static resolveCircleSelectionTolerance(distanceSquared, radiusSquared) {
        void distanceSquared
        void radiusSquared
        return CIRCLE_SELECTION_TOLERANCE
    }

    /**
     * Legalizes every non-constrained shared edge through Lawson edge flips while preserving order ids.
     *
     * Edge flips mutate existing elements instead of creating newly ordered ones. Reusing the
     * current order ids for the two flipped triangle slots keeps the JS traversal aligned with that
     * element-age model.
     *
     * @param {number[][]} positions Full UV position list.
     * @param {number[][]} triangles Current triangle triplets.
     * @param {number[]} triangleOrders Ordered triangle order ids aligned with `triangles`.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {number} [nextTriangleOrder=triangleOrders.length] Unused passthrough for insertion helpers.
     * @returns {{triangles: number[][], triangleOrders: number[], nextTriangleOrder: number}} Legalized triangle triplets plus order ids.
     * @internal
     */
    static legalizeWithOrder(positions, triangles, triangleOrders, constrainedEdges, nextTriangleOrder = triangleOrders.length + 1) {
        const stabilizedTriangles = triangles.map((triangle) => triangle.slice())
        const stabilizedTriangleOrders = triangleOrders.slice()
        const edgeIndex = new MutableTriangleEdgeIndex(stabilizedTriangles)
        const candidateQueue = new DenseRankEdgeCandidateQueue()
        const maxIterations = Math.max(stabilizedTriangles.length * Math.max(positions.length, 1) * 4, 1)

        for (const record of edgeIndex.orderedRecords()) {
            candidateQueue.upsert(record)
        }

        let flipCount = 0
        let candidateRecord
        while (flipCount < maxIterations && (candidateRecord = candidateQueue.shift(edgeIndex))) {
            if (constrainedEdges.has(candidateRecord.key) || candidateRecord.incidentRanks.length !== 2) {
                continue
            }

            const firstSharedIndex = candidateRecord.firstIndex
            const secondSharedIndex = candidateRecord.secondIndex
            const firstTriangleIndex = Math.floor(candidateRecord.incidentRanks[0] / 3)
            const secondTriangleIndex = Math.floor(candidateRecord.incidentRanks[1] / 3)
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

            const changeSet = edgeIndex.replaceTrianglePairIndexedReusable(
                firstTriangleIndex,
                [firstOppositeIndex, firstSharedIndex, secondOppositeIndex],
                secondTriangleIndex,
                [firstOppositeIndex, secondOppositeIndex, secondSharedIndex]
            )
            flipCount += 1

            for (const edgeId of changeSet.retiredEdgeIds) {
                candidateQueue.remove(edgeId)
            }
            for (const record of changeSet.liveRecords) {
                candidateQueue.upsert(record)
            }
        }

        return {
            triangles: stabilizedTriangles,
            triangleOrders: stabilizedTriangleOrders,
            nextTriangleOrder
        }
    }

    /**
     * Reports whether one free diagonal should flip under the constrained-Delaunay criterion.
     *
     * @param {number[]} firstShared Shared edge start.
     * @param {number[]} secondShared Shared edge end.
     * @param {number[]} firstOpposite First opposite vertex.
     * @param {number[]} secondOpposite Second opposite vertex.
     * @returns {boolean} `true` when the diagonal should flip.
     * @internal
     */
    static shouldFlipUnconstrainedDiagonal(firstShared, secondShared, firstOpposite, secondOpposite) {
        if (
            !DelaunayTriangles.formsConvexQuadrilateral(firstShared, secondShared, firstOpposite, secondOpposite) ||
            PlanarGeometry.pointOnSegment2D(firstOpposite, firstShared, secondShared) ||
            PlanarGeometry.pointOnSegment2D(secondOpposite, firstShared, secondShared)
        ) {
            return false
        }

        const circumcircle = DelaunayTriangles.describeCircumcircle2D(firstOpposite, firstShared, secondShared)
        if (!circumcircle) {
            return false
        }

        const distanceSquared = (secondOpposite[0] - circumcircle.center[0]) ** 2 + (secondOpposite[1] - circumcircle.center[1]) ** 2
        const delta = circumcircle.radiusSquared - distanceSquared
        if (delta > 1e-12) {
            return true
        }

        if (Math.abs(delta) > 1e-12) {
            return false
        }

        const currentDiagonalLength = (firstShared[0] - secondShared[0]) ** 2 + (firstShared[1] - secondShared[1]) ** 2
        const flippedDiagonalLength = (firstOpposite[0] - secondOpposite[0]) ** 2 + (firstOpposite[1] - secondOpposite[1]) ** 2
        return flippedDiagonalLength + 1e-12 < currentDiagonalLength
    }

    /**
     * Reports whether the two diagonal candidates form one convex quadrilateral.
     *
     * @param {number[]} firstShared Shared edge start.
     * @param {number[]} secondShared Shared edge end.
     * @param {number[]} firstOpposite First opposite vertex.
     * @param {number[]} secondOpposite Second opposite vertex.
     * @returns {boolean} `true` when the quadrilateral is convex.
     * @internal
     */
    static formsConvexQuadrilateral(firstShared, secondShared, firstOpposite, secondOpposite) {
        const sharedSideA = PlanarGeometry.signedTriangleArea2D(firstShared, secondShared, firstOpposite)
        const sharedSideB = PlanarGeometry.signedTriangleArea2D(firstShared, secondShared, secondOpposite)
        const flippedSideA = PlanarGeometry.signedTriangleArea2D(firstOpposite, secondOpposite, firstShared)
        const flippedSideB = PlanarGeometry.signedTriangleArea2D(firstOpposite, secondOpposite, secondShared)
        return sharedSideA * sharedSideB < -1e-12 && flippedSideA * flippedSideB < -1e-12
    }

    /**
     * Inserts one point into the current Bowyer-Watson triangulation.
     *
     * @param {number[][]} allPoints Full point pool including super-triangle nodes.
     * @param {number[][]} triangles Current triangle index triplets.
     * @param {number} pointIndex Point index to insert.
     * @returns {number[][]} Updated triangle index triplets.
     * @internal
     */
    static insertPoint(allPoints, triangles, pointIndex) {
        return DelaunayTriangles.insertPointWithOrder(
            allPoints,
            triangles,
            ReplayTriangleGeometry.buildSequentialTriangleOrderIds(triangles.length),
            pointIndex,
            triangles.length + 1
        ).triangles
    }

    /**
     * Inserts one point into the current Bowyer-Watson triangulation while preserving element ids.
     *
     * The geometry kernel appends new elements for every cavity boundary triangle and never renumbers the live
     * domain after deletions. Carrying that id lineage lets later active triangle set replay use the
     * same packed-map iteration order as the mesh.
     *
     * @param {number[][]} allPoints Full point pool including super-triangle nodes.
     * @param {number[][]} triangles Current triangle index triplets.
     * @param {number[]} triangleOrders Ordered element ids aligned with `triangles`.
     * @param {number} pointIndex Point index to insert.
     * @param {number} [nextTriangleOrder=triangleOrders.length + 1] Next appended element id.
     * @param {boolean} [useCircleSelection=false] Use the stored-radius shot-circle predicate.
     * @returns {{triangles: number[][], triangleOrders: number[], nextTriangleOrder: number}} Updated triangles and ids.
     * @internal
     */
    static insertPointWithOrder(
        allPoints,
        triangles,
        triangleOrders,
        pointIndex,
        nextTriangleOrder = triangleOrders.length + 1,
        useCircleSelection = false
    ) {
        const point = allPoints[pointIndex]
        const badTriangles = []
        const badTriangleIndexes = new Set()
        for (let triangleIndex = 0; triangleIndex < triangles.length; triangleIndex += 1) {
            const triangle = triangles[triangleIndex]
            const circumcircle = useCircleSelection
                ? null
                : DelaunayTriangles.describeCircumcircle2D(allPoints[triangle[0]], allPoints[triangle[1]], allPoints[triangle[2]])
            const containsPoint = useCircleSelection
                ? DelaunayTriangles.triangleCircumcircleContainsPoint(allPoints, triangle, point)
                : Boolean(
                      circumcircle &&
                      (point[0] - circumcircle.center[0]) ** 2 + (point[1] - circumcircle.center[1]) ** 2 <=
                          circumcircle.radiusSquared + 1e-9
                  )
            if (containsPoint) {
                badTriangles.push(triangle)
                badTriangleIndexes.add(triangleIndex)
            }
        }

        const boundaryEdges = new Map()
        for (const triangle of badTriangles) {
            for (const [firstIndex, secondIndex] of [
                [triangle[0], triangle[1]],
                [triangle[1], triangle[2]],
                [triangle[2], triangle[0]]
            ]) {
                const key = firstIndex < secondIndex ? `${firstIndex},${secondIndex}` : `${secondIndex},${firstIndex}`
                boundaryEdges.set(key, (boundaryEdges.get(key) ?? 0) + 1)
            }
        }

        const remainingTriangles = triangles.filter((unusedTriangle, triangleIndex) => !badTriangleIndexes.has(triangleIndex))
        const remainingTriangleOrders = triangleOrders.filter((unusedOrder, triangleIndex) => !badTriangleIndexes.has(triangleIndex))
        for (const [key, count] of boundaryEdges) {
            if (count !== 1) {
                continue
            }

            const [firstIndex, secondIndex] = key.split(',').map(Number)
            remainingTriangles.push([firstIndex, secondIndex, pointIndex])
            remainingTriangleOrders.push(nextTriangleOrder)
            nextTriangleOrder += 1
        }

        return {
            triangles: remainingTriangles,
            triangleOrders: remainingTriangleOrders,
            nextTriangleOrder
        }
    }

    /**
     * Describes the circumcircle of one non-degenerate 2D triangle.
     *
     * @param {number[]} first First triangle vertex.
     * @param {number[]} second Second triangle vertex.
     * @param {number[]} third Third triangle vertex.
     * @returns {{center: number[], radius: number, radiusSquared: number}|null} Circumcircle data.
     * @internal
     */
    static describeCircumcircle2D(first, second, third) {
        if (!DelaunayTriangles.writeCircumcircle2D(first, second, third, CIRCUMCIRCLE_SCRATCH, 0)) {
            return null
        }
        return {
            center: [CIRCUMCIRCLE_SCRATCH[0], CIRCUMCIRCLE_SCRATCH[1]],
            radius: CIRCUMCIRCLE_SCRATCH[2],
            radiusSquared: CIRCUMCIRCLE_SCRATCH[3]
        }
    }

    /**
     * Writes the circumcircle of a 2D triangle into numeric storage.
     *
     * The values are the same binary64 results as `describeCircumcircle2D`, which reads them back
     * from here; callers that keep circles in typed blocks avoid the record and center allocations.
     *
     * @param {number[]} first First triangle vertex.
     * @param {number[]} second Second triangle vertex.
     * @param {number[]} third Third triangle vertex.
     * @param {Float64Array} values Destination receiving center U, center V, stored radius and its square.
     * @param {number} offset Index of the center U slot in `values`.
     * @returns {boolean} Whether the circle exists; `values` is left unchanged when it does not.
     */
    static writeCircumcircle2D(first, second, third, values, offset) {
        const firstLinkU = third[0] - second[0]
        const firstLinkV = second[1] - third[1]
        if (firstLinkU * firstLinkU + firstLinkV * firstLinkV < CIRCLE_SELECTION_TOLERANCE) {
            return false
        }

        const secondLinkU = first[0] - third[0]
        const secondLinkV = third[1] - first[1]
        if (secondLinkU * secondLinkU + secondLinkV * secondLinkV < CIRCLE_SELECTION_TOLERANCE) {
            return false
        }

        const thirdLinkU = second[0] - first[0]
        const thirdLinkV = first[1] - second[1]
        if (thirdLinkU * thirdLinkU + thirdLinkV * thirdLinkV < CIRCLE_SELECTION_TOLERANCE) {
            return false
        }

        const denominator = 2 * (first[0] * firstLinkV + second[0] * secondLinkV + third[0] * thirdLinkV)
        // Use the smallest normal double as the cutoff. Number.MIN_VALUE is the
        // smallest subnormal. The guard prevents an overflowing reciprocal for skinny triples.
        if (Math.abs(denominator) < 2 ** -1022) {
            return false
        }

        const inverseDenominator = 1 / denominator
        const firstSquareModulus = first[0] * first[0] + first[1] * first[1]
        const secondSquareModulus = second[0] * second[0] + second[1] * second[1]
        const thirdSquareModulus = third[0] * third[0] + third[1] * third[1]
        const centerU =
            (firstSquareModulus * firstLinkV + secondSquareModulus * secondLinkV + thirdSquareModulus * thirdLinkV) * inverseDenominator
        const centerV =
            (firstSquareModulus * firstLinkU + secondSquareModulus * secondLinkU + thirdSquareModulus * thirdLinkU) * inverseDenominator
        const maxVertexRadiusSquared = Math.max(
            (centerU - first[0]) ** 2 + (centerV - first[1]) ** 2,
            (centerU - second[0]) ** 2 + (centerV - second[1]) ** 2,
            (centerU - third[0]) ** 2 + (centerV - third[1]) ** 2
        )
        // Circumcircle construction expands the measured radius by two machine epsilons after
        // taking the square root. Keeping that operation order matters for nominally cocircular nodes.
        const storedRadius = Math.sqrt(maxVertexRadiusSquared) + 2 * Number.EPSILON
        values[offset] = centerU
        values[offset + 1] = centerV
        values[offset + 2] = storedRadius
        values[offset + 3] = storedRadius * storedRadius
        return true
    }

    /**
     * Describes the circle used by the shot-circle selector.
     *
     * Add twice the machine epsilon to the greatest vertex distance after
     * taking the square root. The shared circumcircle helper implements that operation order, so
     * selection circles reuse it unchanged.
     *
     * @param {number[]} first First triangle vertex.
     * @param {number[]} second Second triangle vertex.
     * @param {number[]} third Third triangle vertex.
     * @returns {{center: number[], radius: number, radiusSquared: number}|null} Ordered circle data.
     */
    static describeSelectionCircle2D(first, second, third) {
        return DelaunayTriangles.describeCircumcircle2D(first, second, third)
    }

    /**
     * Reports whether both shot-circle record constructors are still this module's own implementations.
     *
     * While they are, `writeCircumcircle2D` yields exactly the coefficients those constructors would record,
     * so a selector may store them numerically. A replaced or instrumented constructor must observe every bind.
     *
     * @returns {boolean} Whether `describeSelectionCircle2D` and `describeCircumcircle2D` are the originals.
     */
    static constructsSelectionCircles() {
        return (
            DelaunayTriangles.describeSelectionCircle2D === DESCRIBE_SELECTION_CIRCLE &&
            DelaunayTriangles.describeCircumcircle2D === DESCRIBE_CIRCUMCIRCLE
        )
    }

    /**
     * Reports whether one 2D point lies inside or on a triangle.
     *
     * @param {number[]} point Query point.
     * @param {number[]} a First triangle vertex.
     * @param {number[]} b Second triangle vertex.
     * @param {number[]} c Third triangle vertex.
     * @returns {boolean} `true` when the point lies inside the triangle.
     * @internal
     */
    static pointInsideTriangle2D(point, a, b, c) {
        const firstArea = PlanarGeometry.signedTriangleArea2D(a, b, point)
        const secondArea = PlanarGeometry.signedTriangleArea2D(b, c, point)
        const thirdArea = PlanarGeometry.signedTriangleArea2D(c, a, point)
        const hasNegative = firstArea < -1e-9 || secondArea < -1e-9 || thirdArea < -1e-9
        const hasPositive = firstArea > 1e-9 || secondArea > 1e-9 || thirdArea > 1e-9
        return !(hasNegative && hasPositive)
    }

    /**
     * Evaluates one trim-polygon triangulation back onto its hosting surface.
     *
     * @param {object} surface Hosting surface descriptor.
     * @param {boolean} sameSense STEP face orientation flag.
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Ordered boundary-loop samples.
     * @param {{positions: number[][], indices: number[]}} triangulation UV triangulation payload.
     * @param {number[][]|null} [interiorPoints=null] Optional 3D interior points aligned with the interior UVs.
     * @param {{triangleOrientation?: 'local-normal'|'face-winding'|'parametric-winding', normalMode?: 'surface'|'poly-triangulation', preserveVertices?: boolean, indexedOutput?: boolean}|null} [options=null] Replay options.
     * @returns {{positions: number[][], normals: number[][], indices: number[], preserveWinding?: boolean, preserveVertices?: boolean}} Sampled face geometry.
     * @internal
     */
    static buildTrimmedSurfacePolygonSample(surface, sameSense, boundaryLoop, triangulation, interiorPoints = null, options = null) {
        const positions = []
        const normals = []
        const indices = []
        const evaluationOptions = surface?.type === 'bspline_surface' ? { clampUv: false } : undefined
        const useFaceTriangleOrientation = options?.triangleOrientation === 'face-winding'
        const useParametricTriangleOrientation = options?.triangleOrientation === 'parametric-winding'

        // Calculate vertex normals from the stored indexed triangles.
        // Parametric winding can reuse shared XYZ coordinates. Local winding needs analytic directions.
        const publishNodes =
            options?.indexedOutput === true &&
            (useFaceTriangleOrientation || useParametricTriangleOrientation) &&
            options?.normalMode !== 'poly-triangulation'
        if (publishNodes) {
            for (let index = 0; index < triangulation.positions.length; index++) {
                const point = index < boundaryLoop.length ? boundaryLoop[index]?.position : interiorPoints?.[index - boundaryLoop.length]
                positions.push(
                    point ?? AnalyticGeometry.evaluateSurface(surface, triangulation.positions[index], evaluationOptions).position
                )
            }
        } else {
            for (let index = 0; index < triangulation.positions.length; index += 1) {
                const uv = triangulation.positions[index]
                const evaluation = AnalyticGeometry.evaluateSurface(surface, uv, evaluationOptions)
                const exactInteriorPosition = index >= boundaryLoop.length ? (interiorPoints?.[index - boundaryLoop.length] ?? null) : null
                positions.push(
                    boundaryLoop[index]
                        ? // Frontier points use the shared 3D curve polygon.
                          // Distinct seam occurrences retain those points even when the analytic
                          // support differs by the curve-on-surface approximation tolerance.
                          boundaryLoop[index].position
                        : (exactInteriorPosition ?? evaluation.position)
                )
                normals.push(sameSense ? evaluation.normal : evaluation.normal.map((value) => -value))
            }
        }

        for (let index = 0; index < triangulation.indices.length; index += 3) {
            const firstIndex = triangulation.indices[index]
            const secondIndex = triangulation.indices[index + 1]
            const thirdIndex = triangulation.indices[index + 2]
            if (useFaceTriangleOrientation || useParametricTriangleOrientation) {
                const parametricTriangleIsReversed =
                    useParametricTriangleOrientation &&
                    PlanarGeometry.signedTriangleArea2D(
                        triangulation.positions[firstIndex],
                        triangulation.positions[secondIndex],
                        triangulation.positions[thirdIndex]
                    ) < 0
                const reverseTriangle = parametricTriangleIsReversed !== (sameSense === false)
                indices.push(firstIndex, reverseTriangle ? thirdIndex : secondIndex, reverseTriangle ? secondIndex : thirdIndex)
            } else {
                TriangleRefinement.pushLocallyOrientedTriangle(indices, positions, normals, firstIndex, secondIndex, thirdIndex)
            }
        }

        if (options?.normalMode === 'poly-triangulation') {
            normals.splice(0, normals.length, ...TriangleRefinement.computePolyTriangulationVertexNormals(positions, indices, true))
        }

        return {
            positions,
            normals,
            indices,
            ...(useFaceTriangleOrientation || useParametricTriangleOrientation ? { preserveWinding: true } : {}),
            ...(options?.preserveVertices === true ? { preserveVertices: true } : {})
        }
    }
}

// The circle inspector compares squared distance against parameter tolerance squared.
const PARAMETER_RESOLUTION = 1e-9
const CIRCLE_SELECTION_TOLERANCE = PARAMETER_RESOLUTION * PARAMETER_RESOLUTION
// describeCircumcircle2D reads the numeric circle construction result back from this synchronous scratch slot.
const CIRCUMCIRCLE_SCRATCH = new Float64Array(4)
// Module-load identities checked by constructsSelectionCircles.
const DEFAULT_SELECTION_TOLERANCE = DelaunayTriangles.resolveCircleSelectionTolerance
const DESCRIBE_SELECTION_CIRCLE = DelaunayTriangles.describeSelectionCircle2D
const DESCRIBE_CIRCUMCIRCLE = DelaunayTriangles.describeCircumcircle2D
