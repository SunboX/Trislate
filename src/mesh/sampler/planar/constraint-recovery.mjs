import { PlanarMesher } from '../planar-mesher.mjs'
import { BoundaryConstraintEdges } from '../bspline/polygons/boundary-constraint-edges.mjs'
import { ReplayTriangleGeometry } from '../bspline/polygons/replay-triangle-utils.mjs'
import { DelaunayTriangles } from '../bspline/polygons/triangle-cleanup.mjs'
import { IndexedEdgeCandidateQueue } from '../triangulation/indexed-edge-candidate-queue.mjs'
import { MutableTriangleEdgeIndex } from '../triangulation/mutable-triangle-edge-index.mjs'

/** Restores planar constraints in the mesh with deterministic ordered link edits. */
export class PlanarConstraintRecovery {
    /**
     * Applies hard frontier edges for selected planar loops.
     *
     * The Delaunay face mesher inserts all classifier nodes into one mesh, then keeps straight
     * classifier wires as constrained frontiers. Dense circular holes can remain point-Delaunay driven,
     * but polygonal voids need these edge flips so no domain triangle crosses a stored line segment.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {number[][]} triangles Current Delaunay triangle triplets.
     * @param {number[][]} loopIndexChains Loop sample-index chains.
     * @param {number[]|Set<number>|undefined} constrainedLoopIndexes Loop indexes to constrain.
     * @returns {number[][]} Triangles after constraint replay.
     * @internal
     */
    static enforceLoopEdges(positions, triangles, loopIndexChains, constrainedLoopIndexes) {
        const loopIndexes = PlanarConstraintRecovery.#normalizeConstrainedLoopIndexes(constrainedLoopIndexes, loopIndexChains.length)
        if (loopIndexes.size === 0 || triangles.length === 0) {
            return triangles
        }

        const replayState = {
            triangles: triangles.map((triangle) => triangle.slice()),
            edgeIndex: null
        }
        replayState.edgeIndex = new MutableTriangleEdgeIndex(replayState.triangles)
        const constraintEntries = []
        const constrainedEdges = new Set()
        for (const loopIndex of loopIndexes) {
            const loop = loopIndexChains[loopIndex] ?? []
            if (loop.length < 2) {
                continue
            }

            for (let index = 0; index < loop.length; index += 1) {
                const firstIndex = loop[index]
                const secondIndex = loop[(index + 1) % loop.length]
                if (firstIndex === secondIndex) {
                    continue
                }

                constraintEntries.push({
                    firstIndex,
                    secondIndex,
                    key: BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
                })
                PlanarConstraintRecovery.#enforceConstrainedPlanarEdge(positions, replayState, firstIndex, secondIndex, constrainedEdges)
                constrainedEdges.add(BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex))
            }
        }

        return PlanarConstraintRecovery.#retryMissingConstrainedPlanarEdges(positions, replayState, constraintEntries, constrainedEdges).triangles
    }

    /**
     * Reports whether one point lies on a segment.
     *
     * @param {number[]} point Candidate point.
     * @param {number[]} first Segment start.
     * @param {number[]} second Segment end.
     * @returns {boolean} Whether the point lies on the segment.
     * @internal
     */
    static pointOnSegment(point, first, second) {
        const cross = (point[0] - first[0]) * (second[1] - first[1]) - (point[1] - first[1]) * (second[0] - first[0])
        if (Math.abs(cross) > 1e-8) {
            return false
        }

        return (point[0] - first[0]) * (point[0] - second[0]) + (point[1] - first[1]) * (point[1] - second[1]) <= 1e-8
    }

    /**
     * Normalizes the caller-provided constrained loop selection.
     *
     * @param {number[]|Set<number>|undefined} constrainedLoopIndexes Raw loop indexes.
     * @param {number} loopCount Number of available loops.
     * @returns {Set<number>} Valid loop indexes.
     * @private
     */
    static #normalizeConstrainedLoopIndexes(constrainedLoopIndexes, loopCount) {
        const values = constrainedLoopIndexes instanceof Set ? constrainedLoopIndexes : (constrainedLoopIndexes ?? [])
        const normalized = new Set()
        for (const value of values) {
            if (Number.isInteger(value) && value >= 0 && value < loopCount) {
                normalized.add(value)
            }
        }
        return normalized
    }

    /**
     * Applies any classifier-frontier edges that were not recovered during the first constraint pass.
     *
     * Later constraints can reshape the local triangulation around earlier frontiers. Rechecking only
     * the currently missing edges lets the flip replay converge on the full planar straight-line graph
     * without repeatedly touching every already satisfied boundary edge.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {{triangles: number[][], edgeIndex: MutableTriangleEdgeIndex}} replayState Mutable replay state.
     * @param {{firstIndex: number, secondIndex: number, key: string}[]} constraintEntries Requested constraint edges.
     * @param {Set<string>} constrainedEdges Locked constraint-edge keys.
     * @returns {{triangles: number[][], edgeIndex: MutableTriangleEdgeIndex}} Replay state after missing-edge retries.
     * @private
     */
    static #retryMissingConstrainedPlanarEdges(positions, replayState, constraintEntries, constrainedEdges) {
        let previousMissingCount = Infinity
        const maxPasses = 8

        for (let pass = 0; pass < maxPasses; pass += 1) {
            const missingEntries = constraintEntries.filter((entry) => !replayState.edgeIndex.has(entry.key))
            if (missingEntries.length === 0 || missingEntries.length >= previousMissingCount) {
                break
            }

            previousMissingCount = missingEntries.length
            for (const entry of missingEntries) {
                PlanarConstraintRecovery.#enforceConstrainedPlanarEdge(positions, replayState, entry.firstIndex, entry.secondIndex, constrainedEdges)
            }
        }

        return replayState
    }

    /**
     * Flips intersecting free edges until one constrained edge is present in the triangulation.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {{triangles: number[][], edgeIndex: MutableTriangleEdgeIndex}} replayState Mutable replay state.
     * @param {number} firstIndex Constraint start vertex index.
     * @param {number} secondIndex Constraint end vertex index.
     * @param {Set<string>} constrainedEdges Previously locked constraint-edge keys.
     * @returns {{triangles: number[][], edgeIndex: MutableTriangleEdgeIndex}} Updated replay state.
     * @private
     */
    static #enforceConstrainedPlanarEdge(positions, replayState, firstIndex, secondIndex, constrainedEdges) {
        const targetKey = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
        if (replayState.edgeIndex.has(targetKey)) {
            return replayState
        }

        const candidateQueue = new IndexedEdgeCandidateQueue()
        for (const record of PlanarConstraintRecovery.#collectRankedCrossingEdgeRecords(positions, replayState.edgeIndex, firstIndex, secondIndex)) {
            candidateQueue.upsert(record)
        }
        const maxIterations = Math.max(replayState.triangles.length * 4, 1)

        for (let iteration = 0; iteration < maxIterations; iteration += 1) {
            if (replayState.edgeIndex.has(targetKey)) {
                return replayState
            }

            const flipped = PlanarConstraintRecovery.#flipFirstEdgeCrossingConstraint(positions, replayState, candidateQueue, firstIndex, secondIndex, constrainedEdges)
            if (!flipped) {
                return PlanarConstraintRecovery.#recoverConstrainedPlanarEdgeStateByCavity(positions, replayState, firstIndex, secondIndex, constrainedEdges)
            }
        }

        return PlanarConstraintRecovery.#recoverConstrainedPlanarEdgeStateByCavity(positions, replayState, firstIndex, secondIndex, constrainedEdges)
    }

    /**
     * Applies the unchanged cavity fallback and rebuilds the index only after array replacement.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {{triangles: number[][], edgeIndex: MutableTriangleEdgeIndex}} replayState Mutable replay state.
     * @param {number} firstIndex Constraint start vertex index.
     * @param {number} secondIndex Constraint end vertex index.
     * @param {Set<string>} constrainedEdges Previously locked constraint-edge keys.
     * @returns {{triangles: number[][], edgeIndex: MutableTriangleEdgeIndex}} Updated replay state.
     * @private
     */
    static #recoverConstrainedPlanarEdgeStateByCavity(positions, replayState, firstIndex, secondIndex, constrainedEdges) {
        const recoveredTriangles = PlanarConstraintRecovery.#recoverConstrainedPlanarEdgeByCavity(
            positions,
            replayState.triangles,
            firstIndex,
            secondIndex,
            constrainedEdges
        )
        if (recoveredTriangles !== replayState.triangles) {
            replayState.triangles = recoveredTriangles
            replayState.edgeIndex = new MutableTriangleEdgeIndex(replayState.triangles)
        }
        return replayState
    }

    /**
     * Collects live records that properly cross one target segment in first-slot rank order.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {{orderedRecords: () => {key: string, firstIndex: number, secondIndex: number}[]}} edgeIndex Ranked triangle-edge index.
     * @param {number} firstIndex Target segment start vertex index.
     * @param {number} secondIndex Target segment end vertex index.
     * @returns {object[]} Live crossing records in candidate rank order.
     * @private
     */
    static #collectRankedCrossingEdgeRecords(positions, edgeIndex, firstIndex, secondIndex) {
        const crossingRecords = []
        for (const record of edgeIndex.orderedRecords()) {
            if (!positions[record.firstIndex] || !positions[record.secondIndex]) {
                continue
            }

            if (
                PlanarConstraintRecovery.#segmentsProperlyIntersect2D(
                    positions[firstIndex],
                    positions[secondIndex],
                    positions[record.firstIndex],
                    positions[record.secondIndex]
                )
            ) {
                crossingRecords.push(record)
            }
        }
        return crossingRecords
    }

    /**
     * Flips the first unconstrained triangulation edge crossing the target constraint.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {{triangles: number[][], edgeIndex: MutableTriangleEdgeIndex}} replayState Mutable replay state.
     * @param {IndexedEdgeCandidateQueue} candidateQueue Ranked crossing candidates.
     * @param {number} firstIndex Constraint start vertex index.
     * @param {number} secondIndex Constraint end vertex index.
     * @param {Set<string>} constrainedEdges Locked constraint-edge keys.
     * @returns {boolean} `true` when one edge was flipped.
     * @private
     */
    static #flipFirstEdgeCrossingConstraint(positions, replayState, candidateQueue, firstIndex, secondIndex, constrainedEdges) {
        let candidateRecord
        while ((candidateRecord = candidateQueue.shift(replayState.edgeIndex))) {
            if (constrainedEdges.has(candidateRecord.key) || candidateRecord.incidentRanks.length !== 2) {
                continue
            }

            const candidateFirstIndex = candidateRecord.firstIndex
            const candidateSecondIndex = candidateRecord.secondIndex
            if (!positions[candidateFirstIndex] || !positions[candidateSecondIndex]) {
                continue
            }

            const firstTriangleIndex = Math.floor(candidateRecord.incidentRanks[0] / 3)
            const secondTriangleIndex = Math.floor(candidateRecord.incidentRanks[1] / 3)
            const firstOppositeIndex = ReplayTriangleGeometry.resolveOppositeTriangleVertex(
                replayState.triangles[firstTriangleIndex],
                candidateFirstIndex,
                candidateSecondIndex
            )
            const secondOppositeIndex = ReplayTriangleGeometry.resolveOppositeTriangleVertex(
                replayState.triangles[secondTriangleIndex],
                candidateFirstIndex,
                candidateSecondIndex
            )
            if (
                firstOppositeIndex == null ||
                secondOppositeIndex == null ||
                !positions[firstOppositeIndex] ||
                !positions[secondOppositeIndex] ||
                !DelaunayTriangles.formsConvexQuadrilateral(
                    positions[candidateFirstIndex],
                    positions[candidateSecondIndex],
                    positions[firstOppositeIndex],
                    positions[secondOppositeIndex]
                )
            ) {
                continue
            }

            const firstFlippedTriangle = [firstOppositeIndex, candidateFirstIndex, secondOppositeIndex]
            const secondFlippedTriangle = [firstOppositeIndex, secondOppositeIndex, candidateSecondIndex]
            if (
                !PlanarConstraintRecovery.#preservesLockedAdjacentConstraintEdges(
                    [replayState.triangles[firstTriangleIndex], replayState.triangles[secondTriangleIndex]],
                    [firstFlippedTriangle, secondFlippedTriangle],
                    constrainedEdges
                )
            ) {
                continue
            }

            const changeSet = replayState.edgeIndex.replaceTrianglesIndexed([
                { triangleIndex: firstTriangleIndex, triangle: firstFlippedTriangle },
                { triangleIndex: secondTriangleIndex, triangle: secondFlippedTriangle }
            ])
            for (const edgeId of changeSet.retiredEdgeIds) {
                candidateQueue.remove(edgeId)
            }
            for (const record of changeSet.liveRecords) {
                if (
                    PlanarConstraintRecovery.#segmentsProperlyIntersect2D(
                        positions[firstIndex],
                        positions[secondIndex],
                        positions[record.firstIndex],
                        positions[record.secondIndex]
                    )
                ) {
                    candidateQueue.upsert(record)
                }
            }
            return true
        }

        return false
    }

    /**
     * Reports whether an edge flip keeps already inserted frontier edges on the local two-triangle patch.
     *
     * A later constraint may cross a free diagonal next to an earlier classifier edge. The diagonal is
     * legal to flip only when the replacement triangles still contain every locked edge from the local
     * patch; otherwise the replay can silently undo a previously recovered boundary edge.
     *
     * @param {number[][]} originalTriangles Two adjacent triangles before the flip.
     * @param {number[][]} flippedTriangles Replacement triangles after the flip.
     * @param {Set<string>} constrainedEdges Locked constraint-edge keys.
     * @returns {boolean} `true` when no local locked edge is removed.
     * @private
     */
    static #preservesLockedAdjacentConstraintEdges(originalTriangles, flippedTriangles, constrainedEdges) {
        const lockedOriginalEdges = new Set()
        for (const triangle of originalTriangles) {
            for (const key of PlanarConstraintRecovery.#collectTriangleEdgeKeys(triangle)) {
                if (constrainedEdges.has(key)) {
                    lockedOriginalEdges.add(key)
                }
            }
        }

        if (lockedOriginalEdges.size === 0) {
            return true
        }

        const flippedEdges = new Set(flippedTriangles.flatMap((triangle) => PlanarConstraintRecovery.#collectTriangleEdgeKeys(triangle)))
        for (const key of lockedOriginalEdges) {
            if (!flippedEdges.has(key)) {
                return false
            }
        }
        return true
    }

    /**
     * Collects the undirected edge keys for one triangle.
     *
     * @param {number[]} triangle Triangle vertex indexes.
     * @returns {string[]} Triangle edge keys.
     * @private
     */
    static #collectTriangleEdgeKeys(triangle) {
        return [BoundaryConstraintEdges.edgeKey(triangle[0], triangle[1]), BoundaryConstraintEdges.edgeKey(triangle[1], triangle[2]), BoundaryConstraintEdges.edgeKey(triangle[2], triangle[0])]
    }

    /**
     * Inserts one constrained edge by retriangulating the cavity crossed by the target segment.
     *
     * Edge flips can stall when the crossed strip contains boundary triangles or non-convex local
     * quadrilaterals. The generic constrained-Delaunay fallback is to remove the crossed triangle strip,
     * split its boundary by the target edge, and triangulate both resulting polygons.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {number[][]} triangles Current triangle triplets.
     * @param {number} firstIndex Constraint start vertex index.
     * @param {number} secondIndex Constraint end vertex index.
     * @param {Set<string>} constrainedEdges Locked constraint-edge keys.
     * @returns {number[][]} Updated triangle triplets, or the original triangles when recovery fails.
     * @private
     */
    static #recoverConstrainedPlanarEdgeByCavity(positions, triangles, firstIndex, secondIndex, constrainedEdges) {
        const targetKey = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
        if (ReplayTriangleGeometry.buildTriangleEdgeAdjacency(triangles).has(targetKey)) {
            return triangles
        }

        const selectedTriangleIndexes = PlanarConstraintRecovery.#collectConstraintCavityTriangleIndexes(positions, triangles, firstIndex, secondIndex)
        if (selectedTriangleIndexes.size === 0) {
            return triangles
        }

        const boundaryEdges = PlanarConstraintRecovery.#collectCavityBoundaryEdges(triangles, selectedTriangleIndexes)
        const paths = PlanarConstraintRecovery.#traceConstraintCavityBoundaryPaths(boundaryEdges, firstIndex, secondIndex)
        if (!paths) {
            return triangles
        }

        const replacementTriangles = [
            ...PlanarConstraintRecovery.#triangulateConstraintCavityPath(positions, paths[0]),
            ...PlanarConstraintRecovery.#triangulateConstraintCavityPath(positions, [firstIndex, secondIndex, ...paths[1].slice(1, -1).reverse()])
        ]
        if (replacementTriangles.length === 0) {
            return triangles
        }

        const replacementEdges = new Set(replacementTriangles.flatMap((triangle) => PlanarConstraintRecovery.#collectTriangleEdgeKeys(triangle)))
        if (
            !replacementEdges.has(targetKey) ||
            PlanarConstraintRecovery.#removesLockedCavityConstraintEdges(triangles, selectedTriangleIndexes, replacementEdges, constrainedEdges)
        ) {
            return triangles
        }

        return triangles.filter((unusedTriangle, triangleIndex) => !selectedTriangleIndexes.has(triangleIndex)).concat(replacementTriangles)
    }

    /**
     * Collects triangles whose interior strip is crossed by one target constraint segment.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {number[][]} triangles Current triangle triplets.
     * @param {number} firstIndex Constraint start vertex index.
     * @param {number} secondIndex Constraint end vertex index.
     * @returns {Set<number>} Triangle indexes in the crossed cavity.
     * @private
     */
    static #collectConstraintCavityTriangleIndexes(positions, triangles, firstIndex, secondIndex) {
        const selected = new Set()
        const first = positions[firstIndex]
        const second = positions[secondIndex]
        for (let triangleIndex = 0; triangleIndex < triangles.length; triangleIndex += 1) {
            const triangle = triangles[triangleIndex]
            if (triangle.some((index) => !positions[index]) || (triangle.includes(firstIndex) && triangle.includes(secondIndex))) {
                continue
            }

            if (PlanarConstraintRecovery.#triangleIntersectsConstraintSegment(positions, triangle, first, second, firstIndex, secondIndex)) {
                selected.add(triangleIndex)
            }
        }
        return selected
    }

    /**
     * Reports whether one triangle participates in a target constraint cavity.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {number[]} triangle Triangle vertex indexes.
     * @param {number[]} first Constraint start UV.
     * @param {number[]} second Constraint end UV.
     * @param {number} firstIndex Constraint start vertex index.
     * @param {number} secondIndex Constraint end vertex index.
     * @returns {boolean} `true` when the target segment crosses or passes through the triangle.
     * @private
     */
    static #triangleIntersectsConstraintSegment(positions, triangle, first, second, firstIndex, secondIndex) {
        if (!PlanarConstraintRecovery.#boundingBoxesOverlap(first, second, positions[triangle[0]], positions[triangle[1]], positions[triangle[2]])) {
            return false
        }

        for (let index = 0; index < 3; index += 1) {
            const edgeFirstIndex = triangle[index]
            const edgeSecondIndex = triangle[(index + 1) % 3]
            if (
                edgeFirstIndex === firstIndex ||
                edgeFirstIndex === secondIndex ||
                edgeSecondIndex === firstIndex ||
                edgeSecondIndex === secondIndex
            ) {
                continue
            }

            if (PlanarConstraintRecovery.#segmentsProperlyIntersect2D(first, second, positions[edgeFirstIndex], positions[edgeSecondIndex])) {
                return true
            }
        }

        const midpoint = [(first[0] + second[0]) * 0.5, (first[1] + second[1]) * 0.5]
        return PlanarConstraintRecovery.#pointInTriangle2D(midpoint, positions[triangle[0]], positions[triangle[1]], positions[triangle[2]])
    }

    /**
     * Reports whether one constraint segment bbox overlaps one triangle bbox.
     *
     * @param {number[]} first Constraint start UV.
     * @param {number[]} second Constraint end UV.
     * @param {number[]} a First triangle UV.
     * @param {number[]} b Second triangle UV.
     * @param {number[]} c Third triangle UV.
     * @returns {boolean} `true` when the bounding boxes overlap.
     * @private
     */
    static #boundingBoxesOverlap(first, second, a, b, c) {
        const segmentMinX = Math.min(first[0], second[0])
        const segmentMaxX = Math.max(first[0], second[0])
        const segmentMinY = Math.min(first[1], second[1])
        const segmentMaxY = Math.max(first[1], second[1])
        const triangleMinX = Math.min(a[0], b[0], c[0])
        const triangleMaxX = Math.max(a[0], b[0], c[0])
        const triangleMinY = Math.min(a[1], b[1], c[1])
        const triangleMaxY = Math.max(a[1], b[1], c[1])
        return (
            segmentMaxX >= triangleMinX - 1e-9 &&
            triangleMaxX >= segmentMinX - 1e-9 &&
            segmentMaxY >= triangleMinY - 1e-9 &&
            triangleMaxY >= segmentMinY - 1e-9
        )
    }

    /**
     * Collects the boundary graph of a removed triangle cavity.
     *
     * @param {number[][]} triangles Current triangle triplets.
     * @param {Set<number>} selectedTriangleIndexes Removed triangle indexes.
     * @returns {Map<number, Set<number>>} Undirected cavity boundary adjacency.
     * @private
     */
    static #collectCavityBoundaryEdges(triangles, selectedTriangleIndexes) {
        const edgeUseCounts = new Map()
        for (const triangleIndex of selectedTriangleIndexes) {
            const triangle = triangles[triangleIndex]
            for (let index = 0; index < 3; index += 1) {
                const firstIndex = triangle[index]
                const secondIndex = triangle[(index + 1) % 3]
                const key = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
                edgeUseCounts.set(key, {
                    firstIndex,
                    secondIndex,
                    count: (edgeUseCounts.get(key)?.count ?? 0) + 1
                })
            }
        }

        const boundary = new Map()
        for (const entry of edgeUseCounts.values()) {
            if (entry.count !== 1) {
                continue
            }

            PlanarConstraintRecovery.#addBoundaryNeighbor(boundary, entry.firstIndex, entry.secondIndex)
            PlanarConstraintRecovery.#addBoundaryNeighbor(boundary, entry.secondIndex, entry.firstIndex)
        }
        return boundary
    }

    /**
     * Adds one undirected boundary graph neighbor.
     *
     * @param {Map<number, Set<number>>} boundary Boundary adjacency.
     * @param {number} firstIndex Source vertex index.
     * @param {number} secondIndex Neighbor vertex index.
     * @returns {void}
     * @private
     */
    static #addBoundaryNeighbor(boundary, firstIndex, secondIndex) {
        const neighbors = boundary.get(firstIndex) ?? new Set()
        neighbors.add(secondIndex)
        boundary.set(firstIndex, neighbors)
    }

    /**
     * Traces the two cavity boundary chains between the target constraint endpoints.
     *
     * @param {Map<number, Set<number>>} boundary Boundary adjacency.
     * @param {number} firstIndex Constraint start vertex index.
     * @param {number} secondIndex Constraint end vertex index.
     * @returns {number[][]|null} Two endpoint-to-endpoint paths, or `null` on invalid topology.
     * @private
     */
    static #traceConstraintCavityBoundaryPaths(boundary, firstIndex, secondIndex) {
        const startNeighbors = [...(boundary.get(firstIndex) ?? [])]
        if (startNeighbors.length !== 2) {
            return null
        }

        const paths = []
        for (const neighbor of startNeighbors) {
            const path = PlanarConstraintRecovery.#traceCavityBoundaryPath(boundary, firstIndex, neighbor, secondIndex)
            if (!path) {
                return null
            }

            paths.push(path)
        }

        return paths[0].length >= 3 && paths[1].length >= 3 ? paths : null
    }

    /**
     * Traces one cavity boundary chain.
     *
     * @param {Map<number, Set<number>>} boundary Boundary adjacency.
     * @param {number} previousIndex Previous vertex index.
     * @param {number} currentIndex Current vertex index.
     * @param {number} targetIndex Target endpoint index.
     * @returns {number[]|null} Boundary path, or `null` when the graph branches.
     * @private
     */
    static #traceCavityBoundaryPath(boundary, previousIndex, currentIndex, targetIndex) {
        const path = [previousIndex, currentIndex]
        const visited = new Set(path)
        while (currentIndex !== targetIndex) {
            const nextCandidates = [...(boundary.get(currentIndex) ?? [])].filter((index) => index !== previousIndex)
            if (nextCandidates.length !== 1) {
                return null
            }

            previousIndex = currentIndex
            currentIndex = nextCandidates[0]
            if (visited.has(currentIndex) && currentIndex !== targetIndex) {
                return null
            }

            visited.add(currentIndex)
            path.push(currentIndex)
        }
        return path
    }

    /**
     * Triangulates one side of a constraint cavity path.
     *
     * @param {number[][]} positions Unique planar UV positions.
     * @param {number[]} path Polygon path closed by its last-to-first edge.
     * @returns {number[][]} Triangle triplets in global vertex indexes.
     * @private
     */
    static #triangulateConstraintCavityPath(positions, path) {
        if (path.length < 3) {
            return []
        }

        const localPositions = path.map((index) => [positions[index][0], positions[index][1], 0])
        const localIndices = PlanarMesher.triangulate(localPositions).indices
        const triangles = []
        for (let index = 0; index < localIndices.length; index += 3) {
            const triangle = [path[localIndices[index]], path[localIndices[index + 1]], path[localIndices[index + 2]]]
            if (triangle[0] !== triangle[1] && triangle[1] !== triangle[2] && triangle[2] !== triangle[0]) {
                triangles.push(triangle)
            }
        }
        return triangles
    }

    /**
     * Reports whether cavity replacement would remove an existing locked edge.
     *
     * @param {number[][]} triangles Current triangle triplets.
     * @param {Set<number>} selectedTriangleIndexes Removed triangle indexes.
     * @param {Set<string>} replacementEdges Edges present in replacement triangles.
     * @param {Set<string>} constrainedEdges Locked constraint-edge keys.
     * @returns {boolean} `true` when a locked local edge would disappear.
     * @private
     */
    static #removesLockedCavityConstraintEdges(triangles, selectedTriangleIndexes, replacementEdges, constrainedEdges) {
        for (const triangleIndex of selectedTriangleIndexes) {
            for (const key of PlanarConstraintRecovery.#collectTriangleEdgeKeys(triangles[triangleIndex])) {
                if (constrainedEdges.has(key) && !replacementEdges.has(key)) {
                    return true
                }
            }
        }
        return false
    }

    /**
     * Reports whether one point lies inside a planar triangle.
     *
     * @param {number[]} point Candidate UV.
     * @param {number[]} first First triangle UV.
     * @param {number[]} second Second triangle UV.
     * @param {number[]} third Third triangle UV.
     * @returns {boolean} `true` when the point lies inside or on the triangle.
     * @private
     */
    static #pointInTriangle2D(point, first, second, third) {
        const area = PlanarConstraintRecovery.#signedPlanarTriangleArea(first, second, third)
        if (Math.abs(area) < 1e-12) {
            return false
        }

        const winding = area > 0 ? 1 : -1
        return (
            winding * PlanarConstraintRecovery.#signedPlanarTriangleArea(first, second, point) >= -1e-12 &&
            winding * PlanarConstraintRecovery.#signedPlanarTriangleArea(second, third, point) >= -1e-12 &&
            winding * PlanarConstraintRecovery.#signedPlanarTriangleArea(third, first, point) >= -1e-12
        )
    }

    /**
     * Reports whether two segments cross strictly away from their endpoints.
     *
     * @param {number[]} firstStart First segment start.
     * @param {number[]} firstEnd First segment end.
     * @param {number[]} secondStart Second segment start.
     * @param {number[]} secondEnd Second segment end.
     * @returns {boolean} `true` when the segment interiors cross.
     * @private
     */
    static #segmentsProperlyIntersect2D(firstStart, firstEnd, secondStart, secondEnd) {
        if (
            PlanarConstraintRecovery.pointOnSegment(firstStart, secondStart, secondEnd) ||
            PlanarConstraintRecovery.pointOnSegment(firstEnd, secondStart, secondEnd) ||
            PlanarConstraintRecovery.pointOnSegment(secondStart, firstStart, firstEnd) ||
            PlanarConstraintRecovery.pointOnSegment(secondEnd, firstStart, firstEnd)
        ) {
            return false
        }

        return (
            PlanarConstraintRecovery.#signedPlanarTriangleArea(firstStart, firstEnd, secondStart) * PlanarConstraintRecovery.#signedPlanarTriangleArea(firstStart, firstEnd, secondEnd) < -1e-12 &&
            PlanarConstraintRecovery.#signedPlanarTriangleArea(secondStart, secondEnd, firstStart) * PlanarConstraintRecovery.#signedPlanarTriangleArea(secondStart, secondEnd, firstEnd) < -1e-12
        )
    }

    /**
     * Computes one signed planar triangle area doubled.
     *
     * @param {number[]} first First UV point.
     * @param {number[]} second Second UV point.
     * @param {number[]} third Third UV point.
     * @returns {number} Signed doubled area.
     * @private
     */
    static #signedPlanarTriangleArea(first, second, third) {
        return (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0])
    }
}
