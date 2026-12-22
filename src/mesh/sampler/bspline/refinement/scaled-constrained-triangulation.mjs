import { BsplineRangeScale } from './range-scale.mjs'
import { StructuredBsplinePolygon } from '../polygons/sample.mjs'

/** Applies constrained triangles in the scaled working UV range. */
export class ScaledConstraintTriangulation {
    /**
     * Triangulates one constrained polygon in the same face-basis coordinate system used by the geometry kernel.
     *
     * @param {number[][]} boundaryUvs Ordered polygon boundary UV coordinates.
     * @param {number[][]} interiorUvs Interior UV coordinates.
     * @param {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, gridStepU?: number, gridStepV?: number, circleCellCounts?: number[], replaySquaredTolerance?: number}|null} rangeScale Source and working-unit scales, or null to leave UVs unscaled.
     * @param {'delaunay'|'incremental'|'bowyer_watson'} triangulationMode Ordered triangulation strategy.
     * @param {'filtered'|'lawson'|'replay'} constraintMode Boundary-constraint replay strategy.
     * @param {{applyReplayFrontierAdjust?: boolean, constraintEdges?: number[][]|null, constraintBoundaryEdges?: number[][]|null, constraintEdgeOrderMode?: 'stored'|'boundary', boundaryInsertionOrder?: 'source'|'sum', boundaryBaseMode?: 'filtered'|'ordered_polygon'|'classifier_replay', boundaryBaseUvs?: number[][], debugBoundaryReplay?: boolean, preserveReplayTriangleOrder?: boolean, retainReplayState?: true|'private'}} [options={}] Replay options.
     * @returns {{positions: number[][], scaledPositions?: number[][], computedScaledPositions?: number[][], predicateUsesRawUvs?: boolean, indices: number[], triangleOrders?: number[], replayState?: object, rangeScale: object|null}} Raw UVs and connectivity. Private Watson replay retains only its scaled coordinates.
     * @internal
     */
    static triangulateScaledConstrainedPolygon(
        boundaryUvs,
        interiorUvs,
        rangeScale,
        triangulationMode,
        constraintMode,
        options = {}
    ) {
        // Mesh node registration calls parameter scaling
        // on the original parameters. Only the other triangulators need source-scaled input arrays.
        const predicateUsesRawUvs = triangulationMode === 'bowyer_watson'
        let triangulation
        if (predicateUsesRawUvs) {
            triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundaryUvs, interiorUvs, {
                boundaryInsertionOrder: options?.boundaryInsertionOrder === 'source' ? 'source' : 'sum',
                // Delaunay vertex insertion heap-sorts the entire batch by U + V.
                interiorInsertionOrder: 'sum',
                constraintMode,
                ...(rangeScale ? { circleCellCounts: rangeScale.circleCellCounts } : {}),
                geometryScale: ScaledConstraintTriangulation.#buildRawPredicateGeometryScale(rangeScale),
                applyReplayFrontierAdjust: options?.applyReplayFrontierAdjust,
                constraintEdges: options?.constraintEdges,
                constraintBoundaryEdges: options?.constraintBoundaryEdges,
                constraintEdgeOrderMode: options?.constraintEdgeOrderMode,
                boundaryBaseMode: options?.boundaryBaseMode,
                boundaryBaseUvs: options?.boundaryBaseUvs,
                debugBoundaryReplay: options?.debugBoundaryReplay,
                retainReplayState: options?.retainReplayState
            })
        } else {
            const boundary = rangeScale ? boundaryUvs.map((uv) => BsplineRangeScale.scaleUvToFaceBasis(uv, rangeScale)) : boundaryUvs
            const interior = rangeScale ? interiorUvs.map((uv) => BsplineRangeScale.scaleUvToFaceBasis(uv, rangeScale)) : interiorUvs
            triangulation =
                triangulationMode === 'incremental'
                    ? StructuredBsplinePolygon.triangulate(boundary, interior)
                    : StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(boundary, interior)
        }
        const orderedTriangulation =
            options?.preserveReplayTriangleOrder === true
                ? triangulation
                : ScaledConstraintTriangulation.orderTrianglesByInsertedVertexTier(triangulation, boundaryUvs.length)
        if (!rangeScale) {
            return {
                positions: orderedTriangulation.positions.map((uv) => uv.slice()),
                nodeEvaluationUvs: orderedTriangulation.positions.map((uv) => uv.slice()),
                scaledPositions: orderedTriangulation.positions.map((uv) => uv.slice()),
                indices: orderedTriangulation.indices,
                triangleOrders: Array.isArray(orderedTriangulation.triangleOrders) ? orderedTriangulation.triangleOrders.slice() : undefined,
                replayState: orderedTriangulation.replayState,
                rangeScale: null
            }
        }

        const computedScaledPositions = predicateUsesRawUvs
            ? orderedTriangulation.positions.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale))
            : null
        const rawPositions = predicateUsesRawUvs
            ? computedScaledPositions.map((uv) => BsplineRangeScale.unscaleUvFromOrderedFaceBasis(uv, rangeScale))
            : orderedTriangulation.positions.map((uv) => BsplineRangeScale.unscaleUvFromFaceBasis(uv, rangeScale))
        return {
            positions: rawPositions,
            // Evaluate XYZ before scaling and rounding the UV coordinates independently.
            nodeEvaluationUvs: predicateUsesRawUvs ? orderedTriangulation.positions.map((uv) => uv.slice()) : rawPositions,
            // The private Watson graph carries UVs through refinement. No source-unit
            // predicate or output reads a second scaled copy of those same nodes.
            scaledPositions: predicateUsesRawUvs
                ? options?.retainReplayState === 'private'
                    ? undefined
                    : rawPositions.map((uv) => BsplineRangeScale.scaleUvToFaceBasis(uv, rangeScale))
                : orderedTriangulation.positions.map((uv) => uv.slice()),
            computedScaledPositions: computedScaledPositions ?? rawPositions.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale)),
            indices: orderedTriangulation.indices,
            triangleOrders: Array.isArray(orderedTriangulation.triangleOrders) ? orderedTriangulation.triangleOrders.slice() : undefined,
            replayState: orderedTriangulation.replayState,
            boundaryReplay: Array.isArray(orderedTriangulation.boundaryReplay) ? orderedTriangulation.boundaryReplay : undefined,
            predicateUsesRawUvs,
            rangeScale
        }
    }

    /**
     * Builds the direct raw-UV predicate scale used by range-splitter insertion.
     *
     * Keeping the original UVs until this affine transform mirrors
     * parameter scaling exactly and avoids an extra normalized-basis round trip
     * changing cocircular predicates by one ULP.
     *
     * @param {{rangeU?: number[], rangeV?: number[], gridStepU?: number, gridStepV?: number}|null} rangeScale Range scale.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}|null} Direct predicate scale.
     * @private
     */
    static #buildRawPredicateGeometryScale(rangeScale) {
        const rangeU = rangeScale?.rangeU
        const rangeV = rangeScale?.rangeV
        const deltaU = Number(rangeScale?.gridStepU)
        const deltaV = Number(rangeScale?.gridStepV)
        if (
            !Array.isArray(rangeU) ||
            !Array.isArray(rangeV) ||
            !Number.isFinite(Number(rangeU[0])) ||
            !Number.isFinite(Number(rangeV[0])) ||
            !Number.isFinite(deltaU) ||
            !Number.isFinite(deltaV) ||
            Math.abs(deltaU) <= 1e-12 ||
            Math.abs(deltaV) <= 1e-12
        ) {
            return null
        }

        return {
            rangeU: rangeU.slice(),
            rangeV: rangeV.slice(),
            deltaU,
            deltaV,
            replaySquaredTolerance: rangeScale.replaySquaredTolerance
        }
    }

    /**
     * Builds the source-unit predicate scale for replay paths that store normalized face-basis nodes.
     *
     * Constrained Delaunay triangulation runs Watson insertion on the range splitter's source-unit coordinate
     * system. The JS triangulation stores normalized face-basis positions, so this secondary scale maps
     * those stored positions back to the predicate basis without changing returned raw UVs.
     *
     * @param {{deltaU?: number, deltaV?: number, gridStepU?: number, gridStepV?: number}|null} rangeScale Range scale.
     * @returns {{rangeU: number[], rangeV: number[], deltaU: number, deltaV: number}|null} Geometry scale for replay predicates.
     * @internal
     */
    static buildPredicateGeometryScale(rangeScale) {
        const deltaU = Number(rangeScale?.deltaU)
        const deltaV = Number(rangeScale?.deltaV)
        const gridStepU = Number(rangeScale?.gridStepU)
        const gridStepV = Number(rangeScale?.gridStepV)
        if (
            !Number.isFinite(deltaU) ||
            !Number.isFinite(deltaV) ||
            !Number.isFinite(gridStepU) ||
            !Number.isFinite(gridStepV) ||
            Math.abs(deltaU) <= 1e-12 ||
            Math.abs(deltaV) <= 1e-12 ||
            Math.abs(gridStepU) <= 1e-12 ||
            Math.abs(gridStepV) <= 1e-12
        ) {
            return null
        }

        return {
            rangeU: [0, 1],
            rangeV: [0, 1],
            deltaU: gridStepU / deltaU,
            deltaV: gridStepV / deltaV
        }
    }

    /**
     * Reorders triangles by the latest inserted interior vertex they reference.
     *
     * Triangle insertion appends new triangles when free vertices are inserted, so the untouched
     * boundary-only frontier triangles keep the lowest element ids while triangles that include newer
     * inserted vertices appear later in the domain walk. Sorting by inserted-vertex participation
     * reconstructs that age layering without perturbing triangle connectivity.
     *
     * @param {{positions: number[][], indices: number[], triangleOrders?: number[]}} triangulation Current triangulation payload.
     * @param {number} boundaryCount Number of boundary vertices at the start of `positions`.
     * @returns {{positions: number[][], indices: number[], triangleOrders?: number[]}} Triangle payload reordered by ordered insertion tier.
     * @internal
     */
    static orderTrianglesByInsertedVertexTier(triangulation, boundaryCount) {
        const positions = triangulation?.positions ?? []
        const indices = triangulation?.indices ?? []
        if (positions.length < 3 || indices.length < 6 || boundaryCount <= 0) {
            return triangulation
        }

        const triangleOrders =
            Array.isArray(triangulation?.triangleOrders) && triangulation.triangleOrders.length === indices.length / 3
                ? triangulation.triangleOrders
                : null
        const packedMapTriangleOrderRanks = triangleOrders ? ScaledConstraintTriangulation.buildPackedMapTriangleOrderRanks(triangleOrders) : null
        const triangleCount = indices.length / 3
        const orderedTriangleIndexes = new Array(triangleCount)
        const packedMapRanks = packedMapTriangleOrderRanks ? new Array(triangleCount) : null
        const insertedVertexCounts = new Array(triangleCount)
        const newestInsertedVertexIndexes = new Array(triangleCount)
        for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
            const indexOffset = triangleIndex * 3
            let insertedVertexCount = 0
            let newestInsertedVertexIndex = -1
            for (let localIndex = 0; localIndex < 3; localIndex += 1) {
                const vertexIndex = indices[indexOffset + localIndex]
                if (vertexIndex >= boundaryCount) {
                    insertedVertexCount += 1
                    newestInsertedVertexIndex = Math.max(newestInsertedVertexIndex, vertexIndex)
                }
            }
            orderedTriangleIndexes[triangleIndex] = triangleIndex
            if (packedMapRanks) {
                packedMapRanks[triangleIndex] = packedMapTriangleOrderRanks.get(triangleOrders[triangleIndex]) ?? Number.POSITIVE_INFINITY
            }
            insertedVertexCounts[triangleIndex] = insertedVertexCount
            newestInsertedVertexIndexes[triangleIndex] = newestInsertedVertexIndex
        }

        orderedTriangleIndexes.sort(
            (left, right) =>
                (packedMapRanks?.[left] ?? Number.POSITIVE_INFINITY) - (packedMapRanks?.[right] ?? Number.POSITIVE_INFINITY) ||
                insertedVertexCounts[left] - insertedVertexCounts[right] ||
                newestInsertedVertexIndexes[left] - newestInsertedVertexIndexes[right] ||
                left - right
        )

        const orderedIndices = new Array(indices.length)
        const orderedTriangleOrders = triangleOrders ? new Array(triangleCount) : triangulation?.triangleOrders
        for (let targetTriangleIndex = 0; targetTriangleIndex < triangleCount; targetTriangleIndex += 1) {
            const sourceTriangleIndex = orderedTriangleIndexes[targetTriangleIndex]
            const sourceOffset = sourceTriangleIndex * 3
            const targetOffset = targetTriangleIndex * 3
            orderedIndices[targetOffset] = indices[sourceOffset]
            orderedIndices[targetOffset + 1] = indices[sourceOffset + 1]
            orderedIndices[targetOffset + 2] = indices[sourceOffset + 2]
            if (triangleOrders) {
                orderedTriangleOrders[targetTriangleIndex] = triangleOrders[sourceTriangleIndex]
            }
        }

        return {
            ...triangulation,
            indices: orderedIndices,
            triangleOrders: orderedTriangleOrders
        }
    }

    /**
     * Builds packed-map iteration ranks for live triangle ids.
     *
     * `packed integer set<int>` stores 32 consecutive ids per packed node, iterates buckets in
     * ascending order, walks packed nodes newest-first inside each bucket, and then emits the set bits
     * of one packed node in ascending id order. Reconstructing those ranks from the live triangle ids
     * implements the active triangle set walk.
     *
     * @param {number[]} triangleOrders One-based live triangle ids.
     * @returns {Map<number, number>|null} Triangle id to iteration rank, or `null` when the ids are invalid.
     * @internal
     */
    static buildPackedMapTriangleOrderRanks(triangleOrders) {
        if (triangleOrders.length === 0) {
            return null
        }

        let maxTriangleOrder = 0
        for (let triangleIndex = 0; triangleIndex < triangleOrders.length; triangleIndex += 1) {
            const triangleOrder = triangleOrders[triangleIndex]
            if (!Number.isInteger(triangleOrder) || triangleOrder <= 0) {
                return null
            }
            maxTriangleOrder = Math.max(maxTriangleOrder, triangleOrder)
        }

        const packedNodeCount = Math.floor((maxTriangleOrder - 1) / 32) + 1
        const bucketCount = ScaledConstraintTriangulation.#resolvePackedMapBucketCount(packedNodeCount)
        const orderedTriangleOrders = triangleOrders.slice()
        orderedTriangleOrders.sort((leftOrder, rightOrder) => {
            const leftBlockIndex = Math.floor((leftOrder - 1) / 32)
            const rightBlockIndex = Math.floor((rightOrder - 1) / 32)
            const leftBucketIndex = (leftBlockIndex % bucketCount) + 1
            const rightBucketIndex = (rightBlockIndex % bucketCount) + 1
            return leftBucketIndex - rightBucketIndex || rightBlockIndex - leftBlockIndex || leftOrder - rightOrder
        })

        const iterationRanks = new Map()
        for (let currentRank = 0; currentRank < orderedTriangleOrders.length; currentRank += 1) {
            iterationRanks.set(orderedTriangleOrders[currentRank], currentRank)
        }

        return iterationRanks
    }

    /**
     * Resolves the packed-map bucket count for the given packed-node history.
     *
     * packed integer set resizes to the next prime number on first insert and again whenever the
     * packed-node count exceeds the current bucket count. Since triangle ids are allocated
     * sequentially, the highest live id tells us how many packed nodes have existed so far.
     *
     * @param {number} packedNodeCount Number of packed nodes implied by the highest live triangle id.
     * @returns {number} Ordered packed-map bucket count.
     * @private
     */
    static #resolvePackedMapBucketCount(packedNodeCount) {
        if (!Number.isInteger(packedNodeCount) || packedNodeCount <= 0) {
            return 101
        }

        const primeSteps = [
            101, 1009, 2003, 5003, 10007, 20011, 37003, 57037, 65003, 100019, 209953, 472393, 995329, 2359297, 4478977, 9437185, 17915905,
            35831809, 71663617, 150994945, 301989889, 573308929, 1019215873, 2038431745
        ]

        let bucketCount = 1
        for (let packedNodeIndex = 0; packedNodeIndex < packedNodeCount; packedNodeIndex += 1) {
            if (packedNodeIndex === 0 || packedNodeIndex > bucketCount) {
                const requestedSize = packedNodeIndex + 1
                bucketCount = primeSteps.find((prime) => prime >= requestedSize) ?? requestedSize
            }
        }

        return bucketCount
    }
}
