import { BsplineRangeScale } from './range-scale.mjs'
import { StructuredBsplinePolygon } from '../polygons/sample.mjs'
import { BoundaryConstraintEdges } from '../polygons/boundary-constraint-edges.mjs'
import { ReplayStateExport } from '../polygons/node-incidence.mjs'
import { LiveReplayCleanup } from '../polygons/element-domain.mjs'
import { ReplayBoundaryTriangles } from '../polygons/boundary-triangles.mjs'
import { ReplayInteriorInsertion } from '../polygons/interior-insertion.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { TriangleRefinement } from '../../triangulation/triangle-refinement.mjs'
import { collectEarlierDuplicateUvIds } from '../../geometry/uv-point-lookup.mjs'
import { ReplayCircumcircleSelection } from '../polygons/replay-circle-selection.mjs'
import { DelaunayTriangles } from '../polygons/triangle-cleanup.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'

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

/**
 * Continues an exclusively owned replay branch whose range nodes are already registered.
 * Delaunay vertex insertion changes links/elements without moving that node registry. After
 * the first ordinary insertion, its the solver/raw/evaluation UV arrays are likewise stable: another
 * scale/unscale and allocation pass would only copy the same binary64 coordinates.
 * This session is internal to one pre-control operation; callers must own its live graph.
 * @param {number} boundaryCount Registered boundary prefix.
 * @param {object} triangulation Owned branch after the first ordinary insertion.
 * @param {object} rangeScale Fixed face-basis scale.
 * @param {{constraintEdges?: number[][], preserveReplayTriangleOrder?: boolean, deferExports?: boolean}} options Ordering/constraint settings.
 * @returns {{insert: function(number[]): object|null, materialize: function(): object}|null} Registered-node insertion session.
 */
export function createRegisteredReplayInsertionSession(boundaryCount, triangulation, rangeScale, options = {}) {
    const positions = triangulation?.computedScaledPositions
    const state = triangulation?.replayState
    if (
        triangulation?.predicateUsesRawUvs !== true ||
        !Array.isArray(positions) ||
        positions.length < 3 ||
        !state?.nodeLinks ||
        !state?.links ||
        !state?.triangles ||
        triangulation.indices.length < 3
    ) {
        return null
    }
    const registeredIds = new Map()
    const roundedIds = new Map()
    positions.forEach((uv, index) => {
        const key = `${uv[0]},${uv[1]}`
        if (!registeredIds.has(key)) {
            registeredIds.set(key, index)
        }
        const rounded = TriangleRefinement.trimmedUvKey(uv)
        let ids = roundedIds.get(rounded)
        if (!ids) {
            ids = []
            roundedIds.set(rounded, ids)
        }
        ids.push(index)
    })
    const earlierDuplicateUvIds = collectEarlierDuplicateUvIds(positions, PlanarGeometry.pointsEqual)
    const constrainedEdges = BoundaryConstraintEdges.buildEdgeSet(boundaryCount, options.constraintEdges)
    state.computedCircleSelection?.setPositions?.(positions)
    let tracksLiveCleanup = options.deferExports === true && LiveReplayCleanup.beginCleanup(state)
    let current = triangulation
    let pendingExport = false
    /**
     * Materializes only when a consumer needs flat triangles or ordering diagnostics.
     * @returns {object} Current triangulation with stable flat indices, element IDs, and its pre-frontier index snapshot.
     */
    function materialize() {
        // Export returns the graph to its caller. Subsequent ordinary control
        // batches must not retain this session's historical empty-link worklist.
        if (tracksLiveCleanup) {
            LiveReplayCleanup.endCleanup(state)
        }
        tracksLiveCleanup = false
        if (!pendingExport) {
            return current
        }
        const { indices, triangleOrders } = ReplayStateExport.exportFlatTriangulation(state)
        const insertion = { positions, indices, triangleOrders }
        const ordered =
            options.preserveReplayTriangleOrder === true
                ? insertion
                : ScaledConstraintTriangulation.orderTrianglesByInsertedVertexTier(insertion, boundaryCount)
        current = {
            ...current,
            indices: ordered.indices,
            triangleOrders: ordered.triangleOrders,
            preFrontierAdjustIndices: indices.slice()
        }
        pendingExport = false
        return current
    }
    return {
        materialize,
        /**
         * Inserts an existing registration, or requests ordinary allocation when no ID exists.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {unknown} Value produced by the current operation.
         */
        insert(uv) {
            const surfaceUv = BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, rangeScale)
            const pointIndex = registeredIds.get(`${surfaceUv[0]},${surfaceUv[1]}`)
            if (pointIndex === undefined) {
                return null
            }
            if (options.deferExports === true && !tracksLiveCleanup) {
                tracksLiveCleanup = LiveReplayCleanup.beginCleanup(state)
            }
            const wasActive = (roundedIds.get(TriangleRefinement.trimmedUvKey(surfaceUv)) ?? []).some(
                (id) => id < boundaryCount || ReplayStateExport.isRegisteredNodeActive(state, id)
            )
            const outcomes = []
            ReplayBoundaryTriangles.insertReplayPoint(positions, positions, state, pointIndex, constrainedEdges, outcomes, {
                vertexMovability: pointIndex < boundaryCount ? 'frontier' : 'free',
                earlierDuplicateUvIds
            })
            if (options.deferExports === true) {
                ReplayInteriorInsertion.synchronizeStateToLiveTriangles(state)
            } else {
                ReplayInteriorInsertion.synchronizeStateToExportedDomain(state, ReplayStateExport.exportTriangulation(state).triangleOrders)
            }
            current = {
                ...current,
                insertedUvs: wasActive ? [] : [uv.slice()],
                replayOutcomes: outcomes.map((outcome) => ({
                    ...outcome,
                    uv: BsplineRangeScale.unscaleUvFromOrderedFaceBasis(outcome.uv, rangeScale)
                }))
            }
            pendingExport = true
            return options.deferExports === true ? current : materialize()
        }
    }
}

/**
 * Rejects candidates that lie closer than the minimum 3D spacing to a node
 * of any triangle whose circumcircle contains the candidate in UV space.
 */
export class MinSizeRejection {
    // Selector per detached triangulation, built once on first query; see #circleSelection.
    static #selections = new WeakMap()

    /**
     * Reports whether one candidate falls below the ordered neighborhood min-size budget.
     *
     * Deflection control queries the face-basis circle tool to find the triangles shot by one
     * candidate point, then rejects that point when any unique node in the selected neighborhood sits
     * closer than minimum mesh size. Each registered XYZ is read at its first occurrence in triangle order.
     *
     * @param {number[]} uv Candidate raw UV coordinate.
     * @param {number[]} position Candidate 3D position.
     * @param {{scaledPositions?: number[][], positions: number[][], indices: number[], rangeScale: object|null}} triangulation Current triangulation.
     * @param {{position: number[]}[]} evaluations Surface evaluations for the triangulation nodes.
     * @param {number} minSizeSquared Minimum allowed squared 3D spacing.
     * @param {object|null} [controlCircleState=null] Unfiltered live graph for the current registered control batch.
     * @param {{stamps: Uint32Array, generation: number, active: boolean}|null} [nodeVisits=null] Optional control-pass workspace.
     * The query marks dense node IDs for its generation and releases the workspace on return or exception.
     * @returns {boolean} `true` when the candidate should be rejected.
     * @internal
     */
    static rejects(uv, position, triangulation, evaluations, minSizeSquared, controlCircleState = null, nodeVisits = null) {
        const scaledCandidate = triangulation.rangeScale ? BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, triangulation.rangeScale) : uv
        // Each control pass owns its dense node slots. A nested query receives the ordinary sparse set until its caller returns.
        const visits = nodeVisits && !nodeVisits.active ? nodeVisits : null
        if (visits) {
            visits.generation = (visits.generation + 1) >>> 0
            if (visits.generation === 0) {
                visits.stamps.fill(0)
                visits.generation = 1
            }
            visits.active = true
        }
        let checkedVertexIndices = null
        /**
         * Tests one selected node unless this candidate already tested it.
         * @param {number} index Registered node ID.
         * @returns {boolean} Whether the node is previously unseen and strictly inside the squared spacing limit.
         */
        function isNearNode(index) {
            if (visits && Number.isInteger(index) && index >= 0 && index < visits.stamps.length) {
                if (visits.stamps[index] === visits.generation) {
                    return false
                }
                visits.stamps[index] = visits.generation
            } else {
                checkedVertexIndices ??= new Set()
                if (checkedVertexIndices.has(index)) {
                    return false
                }
                checkedVertexIndices.add(index)
            }
            return Vector3.squareDistance(position, evaluations[index].position) < minSizeSquared
        }
        /**
         * Tests each selected node at most once for this candidate.
         * @param {number[]} nodes Registered node IDs of a selected triangle in stored order.
         * @returns {boolean} Whether any previously unseen node is strictly inside the squared spacing limit.
         */
        function hasNearVertex(nodes) {
            for (const index of nodes) {
                if (isNearNode(index)) {
                    return true
                }
            }
            return false
        }

        try {
            // Use the same live circumcircle index for refinement and spacing tests.
            // Read the triangle nodes directly from the corresponding mesh. A
            // detached or compacted triangulation builds its own selector below.
            const live = controlCircleState === triangulation.replayState ? controlCircleState : null
            if (live?.computedCircleSelection) {
                for (const id of live.computedCircleSelection.selectTriangleIds(scaledCandidate)) {
                    const nodes = ReplayStateExport.resolveElementNodes(live, id)
                    if (nodes && hasNearVertex(nodes)) {
                        return true
                    }
                }
                return false
            }
            const circleSelection = MinSizeRejection.#circleSelection(triangulation)
            if (circleSelection) {
                // The shot triangles in selection order, each read from the triplet stored when it was bound.
                const { selector, offsets, nodes } = circleSelection
                for (const triangleId of selector.selectTriangleIds(scaledCandidate)) {
                    const offset = offsets.get(triangleId)
                    if (
                        offset !== undefined &&
                        (isNearNode(nodes[offset]) || isNearNode(nodes[offset + 1]) || isNearNode(nodes[offset + 2]))
                    ) {
                        return true
                    }
                }
                return false
            }

            const scaledPositions = MinSizeRejection.#computedPositions(triangulation)
            for (let index = 0; index < triangulation.indices.length; index += 3) {
                const firstIndex = triangulation.indices[index]
                const secondIndex = triangulation.indices[index + 1]
                const thirdIndex = triangulation.indices[index + 2]
                const circumcircle = DelaunayTriangles.describeCircumcircle2D(
                    scaledPositions[firstIndex],
                    scaledPositions[secondIndex],
                    scaledPositions[thirdIndex]
                )
                if (!circumcircle) {
                    continue
                }

                const distanceSquared =
                    (scaledCandidate[0] - circumcircle.center[0]) ** 2 + (scaledCandidate[1] - circumcircle.center[1]) ** 2
                if (distanceSquared > circumcircle.radiusSquared + 1e-9) {
                    continue
                }

                if (hasNearVertex([firstIndex, secondIndex, thirdIndex])) {
                    return true
                }
            }

            return false
        } finally {
            if (visits) {
                visits.active = false
            }
        }
    }

    /**
     * Uses parameter scaling(true), matching the circle tool and its query point.
     * @param {object} triangulation Raw UVs and optional retained working coordinates.
     * @returns {number[][]} Nodes in the circle-query metric.
     */
    static #computedPositions(triangulation) {
        return (
            triangulation.computedScaledPositions ??
            (triangulation.rangeScale
                ? triangulation.positions.map((uv) => BsplineRangeScale.scaleUvToOrderedFaceBasis(uv, triangulation.rangeScale))
                : (triangulation.scaledPositions ?? triangulation.positions))
        )
    }

    /**
     * Resolves a cached ordered circle selector for the active control mesh.
     *
     * Only nodes of triangles found by the circumcircle query participate in
     * the spacing test. Build one cell selector per triangulation to avoid
     * scanning every triangle for each candidate.
     * Each bound triangle keeps its node triplet in one packed array, addressed by its element ID; a later
     * triangle with the same ID replaces the earlier triplet, as its bind replaces the earlier circle.
     *
     * @param {{positions: number[][], scaledPositions?: number[][], indices: number[], triangleOrders?: number[], rangeScale?: object|null}} triangulation Current triangulation.
     * @returns {import('./types.mjs').MinSizeCircleSelection|null} Bound triangle selector, or null if unavailable.
     */
    static #circleSelection(triangulation) {
        if (!triangulation || typeof triangulation !== 'object') {
            return null
        }

        if (MinSizeRejection.#selections.has(triangulation)) {
            return MinSizeRejection.#selections.get(triangulation)
        }

        const positions = MinSizeRejection.#computedPositions(triangulation)
        const indices = triangulation.indices ?? []
        if ((positions?.length ?? 0) < 3 || indices.length < 3) {
            MinSizeRejection.#selections.set(triangulation, null)
            return null
        }

        const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(
            positions,
            positions,
            triangulation.rangeScale?.circleCellCounts
        )
        if (!selector) {
            MinSizeRejection.#selections.set(triangulation, null)
            return null
        }
        const offsets = new Map()
        // Validated node IDs lie in [0, positions.length) and therefore fit int32.
        const nodes = new Int32Array(indices.length - (indices.length % 3))
        for (let index = 0; index + 2 < indices.length; index += 3) {
            const triangleIndex = index / 3
            const triangleId =
                Array.isArray(triangulation.triangleOrders) && Number.isInteger(triangulation.triangleOrders[triangleIndex])
                    ? triangulation.triangleOrders[triangleIndex]
                    : triangleIndex + 1
            const first = indices[index]
            const second = indices[index + 1]
            const third = indices[index + 2]
            if (
                !MinSizeRejection.#isNode(first, positions.length) ||
                !MinSizeRejection.#isNode(second, positions.length) ||
                !MinSizeRejection.#isNode(third, positions.length)
            ) {
                continue
            }

            nodes[index] = first
            nodes[index + 1] = second
            nodes[index + 2] = third
            offsets.set(triangleId, index)
            // A fresh selector keeps its own binder, so binding the scalars equals binding the triplet.
            selector.bindNodeValues(triangleId, first, second, third)
        }

        const selection = { selector, offsets, nodes }
        MinSizeRejection.#selections.set(triangulation, selection)
        return selection
    }

    /**
     * Checks one triangle node against the node pool.
     * @param {unknown} nodeIndex Value read from the index buffer.
     * @param {number} count Number of nodes.
     * @returns {boolean} Whether it is an integer node ID in [0, count).
     */
    static #isNode(nodeIndex, count) {
        return Number.isInteger(nodeIndex) && nodeIndex >= 0 && nodeIndex < count
    }
}
