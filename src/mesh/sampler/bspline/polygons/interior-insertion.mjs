import { ElementDomain } from './element-domain.mjs'
import { StepMeshingScope } from '../../../../brep/transfer/private-step-meshing-scope.mjs'
import { PlanarMesher } from '../../planar-mesher.mjs'
import { BoundaryConstraintEdges } from './boundary-constraint-edges.mjs'
import { ReplayStateExport } from './replay-state-export.mjs'
import { LiveReplayCleanup } from './live-replay-cleanup.mjs'
import { ReplayPolygonPredicates } from './simple-polygon-predicates.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import { ReplayBoundaryTriangles, resolveDelaunayInsertionOrder } from './boundary-triangles.mjs'
import { ReplayTriangleGeometry } from './replay-triangle-utils.mjs'
import { ReplayCavity } from './cavity-replay.mjs'
import { ReplayTriangles } from './cavity-state.mjs'
import { ReplayLinkIndex } from './replay-state-link-index.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { TriangleRefinement } from '../../triangulation/triangle-refinement.mjs'
import { StructuredBsplinePolygon } from './sample.mjs'
import { ReplayLinks } from './link-replay.mjs'
import { DelaunayTriangles } from './triangle-cleanup.mjs'
import { collectEarlierDuplicateUvIds } from '../../geometry/uv-point-lookup.mjs'
import { allocateInteriorNodeIndices } from './interior-node-allocation.mjs'
import { PackedMap } from './packed-map.mjs'
import { NodeLinkIncidence } from './node-incidence.mjs'
import { CompactedReplayRemap } from './compacted-replay-remap.mjs'
import { RepeatedPolygon } from './repeated-polygon.mjs'

/** Inserts interior nodes and compacts the replay triangulation. */
export class ReplayInteriorInsertion {
    /**
     * Inserts interior UV points into an existing constrained triangulation.
     *
     * @param {number[][]} boundaryUvs Ordered boundary UV positions.
     * @param {{positions?: number[][], indices?: number[], triangleOrders?: number[], replayState?: object}} triangulation Base triangulation.
     * @param {number[][]} interiorUvs Interior UV positions to insert.
     * @param {{registeredNodeIndices?: number[], captureReplayNode?: function(object, object, boolean): void, consumeReplayState?: boolean, constraintMode?: 'lawson'|'replay', constraintEdges?: number[][], constraintBoundaryEdges?: number[][], constraintEdgeOrderMode?: 'stored'|'boundary', geometryScale?: object, interiorInsertionOrder?: 'source'|'sum', collectReplayOutcomes?: boolean, collectReplayDetails?: boolean, applyReplayFrontierAdjust?: boolean, cleanupAtEnd?: boolean}} [options={}] Insertion options.
     * @returns {object} Updated constrained triangulation.
     */
    static insertInteriorPointsIntoConstrainedTriangulation(boundaryUvs, triangulation, interiorUvs, options = {}) {
        const basePositions = triangulation?.positions ?? []
        const baseIndices = triangulation?.indices ?? []
        if (basePositions.length < 3 || baseIndices.length < 3) {
            return {
                positions: basePositions.map(WorkingUv.clone),
                indices: baseIndices.slice()
            }
        }

        const { positions, insertedIndices } = allocateInteriorNodeIndices(
            basePositions,
            interiorUvs,
            options?.constraintMode === 'replay',
            options?.registeredNodeIndices
        )
        const geometryPositions = StructuredBsplinePolygon.resolveTriangulationGeometryPositions(positions, options?.geometryScale)
        let triangles
        let triangleOrders
        if (options?.constraintMode !== 'replay' || !triangulation?.replayState) {
            triangles = ReplayTriangleGeometry.toTriangleTriplets(baseIndices)
            triangleOrders =
                Array.isArray(triangulation?.triangleOrders) && triangulation.triangleOrders.length === triangles.length
                    ? triangulation.triangleOrders.slice()
                    : ReplayTriangleGeometry.buildSequentialTriangleOrderIds(triangles.length)
        }
        const constrainedEdges = BoundaryConstraintEdges.buildEdgeSet(boundaryUvs.length, options?.constraintEdges)
        const boundaryEdgeOrder = BoundaryConstraintEdges.buildEdgeOrder(
            boundaryUvs.length,
            options?.constraintBoundaryEdges ?? options?.constraintEdges,
            options?.constraintEdgeOrderMode
        )
        const replayOutcomes = options?.collectReplayOutcomes ? [] : null
        const insertionOrder = resolveDelaunayInsertionOrder(
            insertedIndices.map((index) => geometryPositions[index]),
            0,
            options?.interiorInsertionOrder
        ).map((index) => insertedIndices[index])
        let replayStateForResult = null
        // The replay domain is snapshotted as a flat index stream; triplets exist only on the Lawson path.
        let flatIndices = null

        if (options?.constraintMode === 'replay') {
            // Delaunay vertex insertion mutates its existing domain. An operation that owns
            // this state exclusively can transfer it instead of forking every node.
            const replayState = triangulation?.replayState
                ? options?.consumeReplayState === true
                    ? triangulation.replayState
                    : ReplayInteriorInsertion.#cloneReplayTriangulationState(triangulation.replayState)
                : ReplayTriangles.createState(triangles, constrainedEdges, null, triangleOrders, boundaryEdgeOrder)
            ReplayInteriorInsertion.insertIntoReplayDomain(
                positions,
                geometryPositions,
                replayState,
                insertionOrder,
                boundaryUvs.length,
                constrainedEdges,
                boundaryEdgeOrder,
                Boolean(options?.registeredNodeIndices),
                replayOutcomes,
                options
            )
            const replayTriangulation = ReplayStateExport.exportFlatTriangulation(replayState)
            flatIndices = replayTriangulation.indices
            triangleOrders = replayTriangulation.triangleOrders
            replayStateForResult = replayState
        } else {
            let nextTriangleOrder = ReplayStateExport.resolveNextTriangleOrder(triangleOrders)
            for (const pointIndex of insertionOrder) {
                const insertedTriangulation = ReplayBoundaryTriangles.insertConstrainedPointWithOrder(
                    geometryPositions,
                    triangles,
                    triangleOrders,
                    pointIndex,
                    constrainedEdges,
                    nextTriangleOrder
                )
                triangles = insertedTriangulation.triangles
                triangleOrders = insertedTriangulation.triangleOrders
                nextTriangleOrder = insertedTriangulation.nextTriangleOrder
            }
        }

        if (options?.constraintMode === 'lawson') {
            triangles = ReplayInteriorInsertion.#orientTrianglesCounterClockwise(geometryPositions, triangles)
        }
        const preFrontierAdjustIndices = options?.collectReplayOutcomes === true ? (flatIndices?.slice() ?? triangles.flat()) : null
        if (options?.constraintMode === 'lawson' && options?.applyReplayFrontierAdjust !== false) {
            const frontierAdjustedTriangulation = ReplayCavity.applyFrontierAdjustToTriangulation(
                positions,
                geometryPositions,
                triangles,
                triangleOrders,
                boundaryEdgeOrder,
                constrainedEdges
            )
            triangles = frontierAdjustedTriangulation.triangles
            triangleOrders = frontierAdjustedTriangulation.triangleOrders
        }

        // The replay domain already reflects constraint enforcement and the
        // removal of auxiliary elements. Pruning by adjacency a second time
        // can delete valid triangles connected through free interior links.
        const cleanedTriangulation =
            options?.constraintMode === 'replay'
                ? { triangles, triangleOrders }
                : DelaunayTriangles.cleanupLooseConstrainedTrianglesWithOrder(
                      geometryPositions,
                      triangles,
                      triangleOrders,
                      constrainedEdges
                  )
        const cleanedTriangles = cleanedTriangulation.triangles
        const cleanedTriangleOrders = cleanedTriangulation.triangleOrders
        if (replayStateForResult) {
            // The replay path keeps the IDs of its complete flat export unchanged.
            ReplayInteriorInsertion.synchronizeStateToExportedDomain(replayStateForResult, cleanedTriangleOrders)
        }
        // The deflection controller reads triangle nodes directly. Rotating a live
        // triangle to begin on its boundary edge changes floating-point summation in
        // its barycenter and can change the next Watson insertion near a free edge.
        const finalizedTriangles = cleanedTriangles
        const finalizedTriangleOrders = cleanedTriangleOrders.slice()
        if (options?.cleanupAtEnd === false) {
            const result = {
                positions,
                // The flat snapshot is owned here and no other result field aliases it.
                indices: flatIndices ?? finalizedTriangles.flat(),
                triangleOrders: finalizedTriangleOrders.slice()
            }
            if (replayOutcomes) {
                result.replayOutcomes = replayOutcomes
            }
            if (preFrontierAdjustIndices) {
                result.preFrontierAdjustIndices = preFrontierAdjustIndices
            }
            if (replayStateForResult) {
                result.replayState = replayStateForResult
            }
            return result
        }

        const positionRemap = {}
        const compactedTriangulation = flatIndices
            ? DelaunayTriangles.compactFlatPositions(positions, flatIndices, positionRemap)
            : DelaunayTriangles.compactPositions(positions, finalizedTriangles, positionRemap)

        const result = {
            positions: compactedTriangulation.positions,
            indices: compactedTriangulation.indices,
            triangleOrders: finalizedTriangleOrders.slice()
        }
        if (replayOutcomes) {
            result.replayOutcomes = replayOutcomes
        }
        if (preFrontierAdjustIndices) {
            result.preFrontierAdjustIndices = preFrontierAdjustIndices
        }
        if (replayStateForResult) {
            result.replayState = CompactedReplayRemap.apply(replayStateForResult, positionRemap)
        }
        return result
    }

    /**
     * Runs Delaunay vertex insertion on the existing node registry and element domain.
     * Both retained deflection control and independently owned insertion use the same
     * point order, frontier adjustment and capture point.
     * @param {number[][]} positions Stored vertex coordinates.
     * @param {number[][]} geometryPositions Scaled positions used by the geometric predicates.
     * @param {object} replayState Live Delaunay domain.
     * @param {number[]} insertionOrder Registered IDs in submission or heap order.
     * @param {number} boundaryCount Registered frontier prefix length.
     * @param {Set} constrainedEdges Physical boundary links.
     * @param {number[][]} boundaryEdgeOrder Frontier constraints in traversal order.
     * @param {boolean} registered Whether mesh vertex index already resolved duplicate IDs.
     * @param {object[]|null} replayOutcomes Optional diagnostic records.
     * @param {object} options Frontier adjustment and diagnostic callbacks.
     * @returns {void}
     */
    static insertIntoReplayDomain(
        positions,
        geometryPositions,
        replayState,
        insertionOrder,
        boundaryCount,
        constrainedEdges,
        boundaryEdgeOrder,
        registered,
        replayOutcomes,
        options
    ) {
        replayState.computedCircleSelection?.setPositions?.(geometryPositions)
        // The vertex index has resolved coincident nodes. Insert vertices by ID,
        // including repeats, without another coordinate comparison.
        const earlierDuplicateUvIds = registered ? new Set() : collectEarlierDuplicateUvIds(positions, PlanarGeometry.pointsEqual)
        const capture = options?.captureReplayNode
        for (const pointIndex of insertionOrder) {
            const wasActive = capture && (pointIndex < boundaryCount || ReplayStateExport.isRegisteredNodeActive(replayState, pointIndex))
            const outcomes = replayOutcomes ?? (capture ? [] : null)
            ReplayBoundaryTriangles.insertReplayPoint(positions, geometryPositions, replayState, pointIndex, constrainedEdges, outcomes, {
                vertexMovability: pointIndex < boundaryCount ? 'frontier' : 'free',
                includeReplayDetails: options?.collectReplayDetails === true,
                earlierDuplicateUvIds
            })
            if (capture) {
                capture(replayState, outcomes.at(-1), wasActive)
            }
        }
        if (options?.applyReplayFrontierAdjust !== false) {
            ReplayCavity.applyReplayFrontierAdjust(
                positions,
                geometryPositions,
                replayState,
                boundaryEdgeOrder,
                constrainedEdges,
                Number.POSITIVE_INFINITY,
                Array.isArray(options?.constraintBoundaryEdges)
            )
        }
    }

    /**
     * Triangulates one polygon through an ordered boundary-first replay.
     *
     * The solver builds the frontier base mesh first, freezes the boundary edges, and then applies accepted
     * surface nodes through local constrained insertion. That path is distinct from both the fully
     * filtered Bowyer-Watson mesh and the ear-clipped Lawson replay, and some parity cases only match
     * when the boundary base mesh is preserved before interior nodes are inserted.
     *
     * @param {number[][]} boundaryUvs Ordered boundary-loop UV coordinates.
     * @param {number[][]} interiorUvs Interior UV coordinates.
     * @param {number[][]} positions Combined boundary and interior UV positions.
     * @param {import('./types.mjs').ReplayPolygonOptions} [options={}] Insertion order, constraints and optional diagnostic outputs.
     * @returns {{positions: number[][], indices: number[], triangleOrders: number[], replayState: object|undefined, boundaryReplay: object[]|null|undefined,
     * replayOutcomes?: {pointIndex: number, uv: number[], outcome: string}[]}} UV vertices, ordered triangles and optional insertion state.
     * @internal
     */
    static triangulateReplayConstrainedPolygon(boundaryUvs, interiorUvs, positions, options = {}) {
        const privateDomain =
            StepMeshingScope.hasUnobservedMeshingInput() &&
            !options?.debugBoundaryReplay &&
            !options?.collectReplayDetails &&
            !options?.collectReplayOutcomes
        const geometryPositions = StructuredBsplinePolygon.resolveTriangulationGeometryPositions(positions, options?.geometryScale)
        const repeated =
            privateDomain && options?.retainReplayState === false
                ? RepeatedPolygon.resolve(boundaryUvs.length, positions, geometryPositions, options)
                : null
        const known = repeated?.read()
        if (known) {
            return {
                positions,
                indices: known.indices,
                triangleOrders: known.triangleOrders,
                replayState: undefined,
                boundaryReplay: null
            }
        }
        const boundaryBaseTriangulation =
            options?.boundaryBaseMode === 'classifier_replay'
                ? ReplayInteriorInsertion.#buildClassifierReplayBoundaryBaseTriangulation(boundaryUvs, options)
                : options?.boundaryBaseMode === 'ordered_polygon'
                  ? {
                        triangles: ReplayInteriorInsertion.remapPolygonBoundaryTriangles(
                            options?.boundaryBaseUvs?.length === boundaryUvs.length ? options.boundaryBaseUvs : boundaryUvs,
                            boundaryUvs,
                            ReplayTriangleGeometry.toTriangleTriplets(
                                ReplayInteriorInsertion.triangulateSimplePolygon(
                                    options?.boundaryBaseUvs?.length === boundaryUvs.length ? options.boundaryBaseUvs : boundaryUvs
                                ).indices
                            )
                        ),
                        triangleOrders: null
                    }
                  : // Register range nodes after the initial boundary
                    // triangulation. Its three removed auxiliary node IDs are therefore
                    // the first IDs reused by that later batch, not IDs after it.
                    // Without another insertion or a published graph the only outputs are indices and element IDs.
                    ReplayBoundaryTriangles.buildPrivateBaseTriangulation(
                        boundaryUvs,
                        boundaryUvs,
                        options,
                        privateDomain,
                        privateDomain && positions.length === boundaryUvs.length && options?.retainReplayState === false ? 'boundary' : false,
                        positions.length > boundaryUvs.length ? geometryPositions.slice(0, boundaryUvs.length) : geometryPositions
                    )
        if (boundaryBaseTriangulation.completedBoundary) {
            const { indices, triangleOrders } = boundaryBaseTriangulation.completedBoundary
            repeated?.retain(indices, triangleOrders)
            return { positions, indices, triangleOrders, replayState: undefined, boundaryReplay: null }
        }
        const retainState = options?.retainReplayState !== false
        const replayOutcomes = options?.collectReplayOutcomes ? [] : null
        let replayState = boundaryBaseTriangulation.replayState
        const triangulation = boundaryBaseTriangulation
        /** @type {{indices: number[], triangleOrders: number[]}|null} */
        let exported = null
        const hasInteriorNodes = positions.length > boundaryUvs.length
        const adjustFrontier =
            options?.applyReplayFrontierAdjust !== false && (hasInteriorNodes || !boundaryBaseTriangulation.frontierAdjusted)
        if (!replayState || hasInteriorNodes || adjustFrontier) {
            const constrainedEdges = BoundaryConstraintEdges.buildEdgeSet(boundaryUvs.length, options?.constraintEdges)
            const boundaryEdgeOrder = BoundaryConstraintEdges.buildEdgeOrder(
                boundaryUvs.length,
                options?.constraintBoundaryEdges ?? options?.constraintEdges,
                options?.constraintEdgeOrderMode
            )
            if (!replayState) {
                const triangleOrders =
                    triangulation.triangleOrders ?? ReplayTriangleGeometry.buildSequentialTriangleOrderIds(triangulation.triangles.length)
                replayState = ReplayTriangles.createPrivateState(
                    triangulation.triangles,
                    constrainedEdges,
                    null,
                    triangleOrders,
                    boundaryEdgeOrder
                )
            }
            replayState.computedCircleSelection?.setPositions?.(geometryPositions)
            if (hasInteriorNodes) {
                const insertionOrder = resolveDelaunayInsertionOrder(
                    geometryPositions.slice(boundaryUvs.length),
                    boundaryUvs.length,
                    options?.interiorInsertionOrder
                )
                const earlierDuplicateUvIds = collectEarlierDuplicateUvIds(positions, PlanarGeometry.pointsEqual)
                for (const pointIndex of insertionOrder) {
                    ReplayBoundaryTriangles.insertReplayPoint(
                        positions,
                        geometryPositions,
                        replayState,
                        pointIndex,
                        constrainedEdges,
                        replayOutcomes,
                        {
                            includeReplayDetails: options?.collectReplayDetails === true,
                            earlierDuplicateUvIds
                        }
                    )
                }
            }
            if (adjustFrontier) {
                ReplayCavity.applyReplayFrontierAdjust(
                    positions,
                    geometryPositions,
                    replayState,
                    boundaryEdgeOrder,
                    constrainedEdges,
                    Number.POSITIVE_INFINITY,
                    Array.isArray(options?.constraintBoundaryEdges)
                )
            }
            // Only the flat node stream leaves this operation, so the domain is exported flat instead of as triplets.
            exported = ReplayStateExport.exportFlatTriangulation(replayState)
        } else if (retainState) {
            // Retain the completed domain until the next insertion batch. Future
            // circle binds still need the returned position pool with the auxiliary nodes removed.
            replayState.computedCircleSelection?.setPositions?.(geometryPositions)
        }
        if (!exported && triangulation.triangles === null) {
            // The untouched base domain, exported here instead of by the base build: same graph, same order.
            exported = ReplayStateExport.exportFlatTriangulation(replayState)
        }
        if (repeated && exported) {
            repeated.retain(exported.indices, exported.triangleOrders)
        }

        // The caller may keep or clone these maps. Restore ordinary mutable collections before the graph leaves this operation.
        // A privately retained graph goes to one refinement that keeps running Delaunay vertex insertion on it. The element domain
        // answers that refinement exactly as its published map would, so it keeps its pages and node lists.
        if (retainState && options?.retainReplayState !== 'private' && replayState.triangles instanceof ElementDomain) {
            replayState.triangles = replayState.triangles.publish()
            replayState.nodeLinks = replayState.nodeLinks.publish()
        }

        return {
            positions,
            indices: exported ? exported.indices : triangulation.triangles.flat(),
            triangleOrders: exported ? exported.triangleOrders : triangulation.triangleOrders,
            // Delaunay vertex insertion keeps the same indexed links between control passes.
            // A refinement that owns the graph can continue using that index until it returns its mesh.
            replayState: options?.retainReplayState === 'private' ? replayState : ReplayLinkIndex.release(replayState, retainState),
            boundaryReplay: boundaryBaseTriangulation.boundaryReplay,
            ...(replayOutcomes ? { replayOutcomes } : {})
        }
    }

    /**
     * Prepares a graph whose owner discards it for an insertion batch that consumes it in place of a fork.
     *
     * The fork made by a non-consuming batch carries every field except the boundary-only fixed
     * key set, so links allocated in that batch are never marked fixed, and it starts without a live
     * cleanup worklist. Clearing both here leaves the consuming batch on the same allocation path.
     * Endpoint-index ownership and circle storage may stay private: both answer exactly as their published forms.
     * @param {object|null|undefined} replayState Graph transferred by its sole owner, or nothing for a batch that creates its own.
     * @returns {void}
     */
    static adoptReplayBranch(replayState) {
        if (!replayState) {
            return
        }
        replayState.fixedEdgeKeys = undefined
        LiveReplayCleanup.endCleanup(replayState)
    }

    /**
     * Snapshots a registered control batch in active triangle set order and cleans its live graph for the next Delaunay vertex insertion.
     * @param {object} replayState Exclusively owned replay mesh with indexed links and oriented triangles.
     * @returns {{indices: number[], triangleOrders: number[]}} Independent flat indices and their corresponding element IDs.
     */
    static exportControlDomain(replayState) {
        const result = ReplayStateExport.exportFlatTriangulation(replayState)
        ReplayInteriorInsertion.synchronizeStateToExportedDomain(replayState, result.triangleOrders)
        return result
    }

    /**
     * Deletes the elements a complete domain export left out, then removes loose free links.
     *
     * Each element of an ordinary packed domain or an element domain is visited exactly once by an export. When every
     * element exported, synchronizing to the exported IDs deletes nothing and only free links need cleanup, so the ID
     * set and the walk over every element are skipped. Any other domain is synchronized element by element.
     * @param {object} replayState Graph whose domain produced `triangleOrders` and has not changed since that export.
     * @param {number[]} triangleOrders IDs of the elements the export resolved, in export order. It is not modified.
     * @returns {void}
     */
    static synchronizeStateToExportedDomain(replayState, triangleOrders) {
        const domain = replayState.triangles
        if (
            ((Object.getPrototypeOf(domain) === PackedMap.prototype &&
                domain.forEachInBucketOrder === PackedMap.prototype.forEachInBucketOrder) ||
                Object.getPrototypeOf(domain) === ElementDomain.prototype) &&
            triangleOrders.length === domain.size
        ) {
            ReplayInteriorInsertion.#removeDanglingReplayStateFreeLinks(replayState)
        } else {
            // Remove incomplete elements in original allocation order to preserve the free-link reuse queue.
            ReplayInteriorInsertion.synchronizeStateToTriangleOrders(replayState, triangleOrders)
        }
    }

    /**
     * Deletes replay-state triangles that the generic loose-triangle cleanup removed.
     *
     * @param {object} replayState Current replay state.
     * @param {number[]} triangleOrders Live triangle ids after cleanup.
     * @returns {void}
     * @internal
     */
    static synchronizeStateToTriangleOrders(replayState, triangleOrders) {
        const liveTriangleOrders = new Set(triangleOrders)
        for (const triangleId of [...replayState.triangles.keys()]) {
            if (!liveTriangleOrders.has(triangleId)) {
                ReplayLinks.deleteTriangle(replayState, triangleId)
            }
        }
        ReplayInteriorInsertion.#removeDanglingReplayStateFreeLinks(replayState)
    }

    /**
     * Cleans an owned live graph without first exporting its complete triangle buffer.
     * This is the same validity filter and loose-link cleanup used by export/synchronize.
     * Keep the same mesh structure alive throughout the entire batch of registered nodes.
     * @param {object} replayState Exclusively owned replay mesh.
     * @returns {void}
     */
    static synchronizeStateToLiveTriangles(replayState) {
        if (LiveReplayCleanup.synchronizeTrackedReplay(replayState, ReplayLinks.removeLink)) {
            return
        }
        // The solver removes elements without allocating iterator entry pairs.
        // This pass only deletes current elements; Map.forEach retains the same
        // insertion traversal and deleted-link reuse order as the former iterator.
        replayState.triangles.forEach((triangle, id) => {
            if (!ReplayStateExport.hasReplayTriangleNodeSlots(replayState, triangle)) {
                ReplayLinks.deleteTriangle(replayState, id)
            }
        })
        ReplayInteriorInsertion.#removeDanglingReplayStateFreeLinks(replayState)
    }

    /**
     * Builds the ordered boundary frontier used before replaying interior surface nodes.
     *
     * The solver does not seed the toroidal frontier with the generic planar-loop triangulator. After the
     * initial Watson insertion, it recursively decomposes the simple polygon at the narrowest valid
     * pivot relative to the first oriented edge. Replaying that recursion in JS preserves the same
     * zipper-like frontier connectivity seen in the torus traces.
     *
     * @param {number[][]} boundaryUvs Ordered boundary UV coordinates.
     * @returns {{positions: number[][], indices: number[]}} Frontier-only triangulation.
     * @internal
     */
    static triangulateSimplePolygon(boundaryUvs) {
        if ((boundaryUvs?.length ?? 0) < 3) {
            return PlanarGeometry.createEmptySample()
        }
        const computedLinks = new Map()
        let nextLinkId = 1
        /**
         * Adds the polygon link.
         * @param {number} firstNode First node used by the operation.
         * @param {number} lastNode Last node used by the operation.
         * @returns {unknown} Value produced by the current operation.
         */
        const addPolygonLink = (firstNode, lastNode) => {
            const key = ReplayPolygonPredicates.linkKey(firstNode, lastNode)
            const existingLink = computedLinks.get(key)
            if (existingLink) {
                return existingLink.firstNode === firstNode && existingLink.lastNode === lastNode ? existingLink.id : -existingLink.id
            }

            const link = {
                id: nextLinkId,
                firstNode,
                lastNode
            }
            computedLinks.set(key, link)
            nextLinkId += 1
            return link.id
        }
        const firstPolygon = []
        const firstPolygonBoxes = []
        for (let index = 0; index < boundaryUvs.length; index += 1) {
            const nextIndex = (index + 1) % boundaryUvs.length
            firstPolygon.push(addPolygonLink(index, nextIndex))
            firstPolygonBoxes.push(ReplayPolygonPredicates.buildBox(boundaryUvs[index], boundaryUvs[nextIndex]))
        }

        const pendingPolygons = [
            {
                polygon: firstPolygon,
                polygonBoxes: firstPolygonBoxes
            }
        ]
        const triangles = []
        while (pendingPolygons.length > 0) {
            let { polygon, polygonBoxes } = pendingPolygons.shift()
            while ((polygon?.length ?? 0) >= 3) {
                const elementaryTriangle = ReplayInteriorInsertion.#resolveSimplePolygonElementaryTriangle(polygon, computedLinks)
                if (elementaryTriangle) {
                    triangles.push(elementaryTriangle)
                    break
                }

                const decomposition = ReplayInteriorInsertion.decomposeOrderedSimplePolygon(
                    polygon,
                    polygonBoxes,
                    boundaryUvs,
                    computedLinks,
                    addPolygonLink
                )
                if (!decomposition) {
                    const polygonVertices = polygon.map((linkInfo) => ReplayPolygonPredicates.orientedNodes(computedLinks, linkInfo)[0])
                    const fallback = PlanarMesher.triangulate(polygonVertices.map((vertexIndex) => [...boundaryUvs[vertexIndex], 0]))
                    for (let index = 0; index < fallback.indices.length; index += 3) {
                        triangles.push([
                            polygonVertices[fallback.indices[index]],
                            polygonVertices[fallback.indices[index + 1]],
                            polygonVertices[fallback.indices[index + 2]]
                        ])
                    }
                    break
                }

                triangles.push(decomposition.triangle)
                if (decomposition.cutPolygon.length > 0) {
                    pendingPolygons.push({
                        polygon: decomposition.cutPolygon,
                        polygonBoxes: decomposition.cutPolygonBoxes
                    })
                }
                polygon = decomposition.remainingPolygon
                polygonBoxes = decomposition.remainingPolygonBoxes
            }
        }

        return {
            positions: boundaryUvs.map(WorkingUv.clone),
            indices: triangles.flat()
        }
    }

    /**
     * Remaps one ordered boundary-base triangulation back onto the canonical boundary loop indices.
     *
     * The toroidal frontier base needs the raw topological walk order to mirror the polygon split,
     * but the rest of the JS replay pipeline already uses the canonical boundary order. Re-indexing the
     * raw frontier triangles onto the canonical loop preserves the frontier graph without
     * perturbing the later surface-node replay order.
     *
     * @param {number[][]} sourceBoundaryUvs Boundary UVs used to build the ordered frontier base.
     * @param {number[][]} targetBoundaryUvs Canonical boundary UVs used by the full replay pipeline.
     * @param {number[][]} triangles Triangle triplets built against `sourceBoundaryUvs`.
     * @returns {number[][]} Triangle triplets expressed in `targetBoundaryUvs` indices.
     * @internal
     */
    static remapPolygonBoundaryTriangles(sourceBoundaryUvs, targetBoundaryUvs, triangles) {
        if (sourceBoundaryUvs === targetBoundaryUvs) {
            return triangles
        }

        const targetIndexByUv = new Map()
        for (let index = 0; index < targetBoundaryUvs.length; index += 1) {
            targetIndexByUv.set(TriangleRefinement.trimmedUvKey(targetBoundaryUvs[index]), index)
        }

        return triangles.map((triangle) =>
            triangle.map((sourceIndex) => {
                const targetIndex = targetIndexByUv.get(TriangleRefinement.trimmedUvKey(sourceBoundaryUvs[sourceIndex]))
                if (targetIndex === undefined) {
                    if (globalThis.process?.env?.TRACE_CAD_BOUNDARY_REMAP === '1') {
                        console.error(
                            'TRACE_BOUNDARY_REMAP',
                            JSON.stringify({
                                sourceIndex,
                                sourceUv: sourceBoundaryUvs[sourceIndex],
                                targetBoundaryUvs
                            })
                        )
                    }
                    throw new Error('Failed to remap one polygon boundary node onto the canonical loop')
                }
                return targetIndex
            })
        )
    }

    /**
     * Resolves the triangle for one elementary three-edge polygon.
     *
     * @param {number[]} polygon Ordered polygon link infos.
     * @param {Map<string, {id: number, firstNode: number, lastNode: number}>} computedLinks Polygon link table.
     * @returns {number[]|null} Triangle triplet, or `null` when the polygon is not elementary.
     * @private
     */
    static #resolveSimplePolygonElementaryTriangle(polygon, computedLinks) {
        if (polygon.length < 3) {
            return null
        }

        if (polygon.length > 3) {
            return null
        }

        const firstEdge = ReplayPolygonPredicates.orientedNodes(computedLinks, polygon[0])
        const secondEdge = ReplayPolygonPredicates.orientedNodes(computedLinks, polygon[1])
        const thirdVertexIndex = secondEdge[0] === firstEdge[0] || secondEdge[0] === firstEdge[1] ? secondEdge[1] : secondEdge[0]
        return [firstEdge[0], firstEdge[1], thirdVertexIndex]
    }

    /**
     * Decomposes a simple polygon recursively along its edges.
     *
     * @param {number[]} polygon Ordered polygon link infos.
     * @param {{min: number[], max: number[]}[]} polygonBoxes Bounding boxes for each polygon edge.
     * @param {number[][]} boundaryUvs Boundary UV coordinates.
     * @param {Map<string, {id: number, firstNode: number, lastNode: number}>} computedLinks Polygon link table.
     * @param {(firstNode: number, lastNode: number) => number} addPolygonLink Link inserter.
     * @returns {{triangle: number[], remainingPolygon: number[], remainingPolygonBoxes: {min: number[], max: number[]}[], cutPolygon: number[], cutPolygonBoxes: {min: number[], max: number[]}[]}|null} Decomposition result.
     * @internal
     */
    static decomposeOrderedSimplePolygon(polygon, polygonBoxes, boundaryUvs, computedLinks, addPolygonLink) {
        const firstEdgeInfo = polygon[0]
        const [firstNode, secondNode] = ReplayPolygonPredicates.orientedNodes(computedLinks, firstEdgeInfo)
        const first = boundaryUvs[firstNode]
        const second = boundaryUvs[secondNode]
        const referenceDirection = [second[0] - first[0], second[1] - first[1]]
        const referenceLength = Math.sqrt(referenceDirection[0] * referenceDirection[0] + referenceDirection[1] * referenceDirection[1])
        // Simple polygon decomposition uses parameter tolerance,
        // including strict comparisons: a point exactly at the tolerance stays eligible.
        if (referenceLength < 1e-9) {
            return null
        }

        const normalizedReferenceDirection = [referenceDirection[0] / referenceLength, referenceDirection[1] / referenceLength]
        let bestPivotEdgeIndex = -1
        let bestDistance = Number.POSITIVE_INFINITY
        let bestAngle = 0

        for (let polygonIndex = 2; polygonIndex < polygon.length; polygonIndex += 1) {
            const pivotVertexIndex = ReplayPolygonPredicates.orientedNodes(computedLinks, polygon[polygonIndex])[0]
            if (pivotVertexIndex === secondNode) {
                continue
            }

            const candidate = boundaryUvs[pivotVertexIndex]
            const candidateDirection = [candidate[0] - second[0], candidate[1] - second[1]]
            const signedDistance =
                normalizedReferenceDirection[0] * candidateDirection[1] - normalizedReferenceDirection[1] * candidateDirection[0]
            const candidateDistance = Math.abs(signedDistance)
            if (candidateDistance < 1e-9 || signedDistance < 0) {
                continue
            }

            const angle = Math.abs(ReplayPolygonPredicates.vectorAngle(normalizedReferenceDirection, candidateDirection))
            if (candidateDistance >= bestDistance && (angle <= bestAngle || angle > Math.PI / 2)) {
                continue
            }

            if (
                ReplayPolygonPredicates.linkIntersectsBoundary(
                    boundaryUvs,
                    polygon,
                    polygonBoxes,
                    computedLinks,
                    firstNode,
                    pivotVertexIndex,
                    polygonIndex
                ) ||
                ReplayPolygonPredicates.linkIntersectsBoundary(
                    boundaryUvs,
                    polygon,
                    polygonBoxes,
                    computedLinks,
                    secondNode,
                    pivotVertexIndex,
                    polygonIndex
                )
            ) {
                continue
            }

            bestPivotEdgeIndex = polygonIndex
            bestDistance = candidateDistance
            bestAngle = angle
        }

        if (bestPivotEdgeIndex < 2) {
            return null
        }

        const pivotVertexIndex = ReplayPolygonPredicates.orientedNodes(computedLinks, polygon[bestPivotEdgeIndex])[0]
        const triangle = [firstNode, secondNode, pivotVertexIndex]
        const firstReplacementEdge = addPolygonLink(secondNode, pivotVertexIndex)
        const secondReplacementEdge = addPolygonLink(pivotVertexIndex, firstNode)
        const triangleLinks = [firstEdgeInfo, firstReplacementEdge, secondReplacementEdge]
        const firstReplacementBox = ReplayPolygonPredicates.buildBox(boundaryUvs[secondNode], boundaryUvs[pivotVertexIndex])
        const secondReplacementBox = ReplayPolygonPredicates.buildBox(boundaryUvs[firstNode], boundaryUvs[pivotVertexIndex])

        if (bestPivotEdgeIndex === 2) {
            const remainingPolygon = polygon.slice(1)
            const remainingPolygonBoxes = polygonBoxes.slice(1)
            remainingPolygon[0] = -secondReplacementEdge
            remainingPolygonBoxes[0] = secondReplacementBox
            return {
                triangle,
                triangleLinks,
                remainingPolygon,
                remainingPolygonBoxes,
                cutPolygon: [],
                cutPolygonBoxes: []
            }
        }

        const remainingPolygon = polygon.slice(0, bestPivotEdgeIndex)
        const remainingPolygonBoxes = polygonBoxes.slice(0, bestPivotEdgeIndex)
        remainingPolygon[0] = -firstReplacementEdge
        remainingPolygonBoxes[0] = firstReplacementBox
        const cutPolygon = bestPivotEdgeIndex < polygon.length - 1 ? [-secondReplacementEdge, ...polygon.slice(bestPivotEdgeIndex)] : []
        const cutPolygonBoxes =
            bestPivotEdgeIndex < polygon.length - 1 ? [secondReplacementBox, ...polygonBoxes.slice(bestPivotEdgeIndex)] : []
        return {
            triangle,
            triangleLinks,
            remainingPolygon,
            remainingPolygonBoxes,
            cutPolygon,
            cutPolygonBoxes
        }
    }

    /**
     * Restores the counter-clockwise triangle invariant used by the Delaunay domain.
     *
     * Lawson flips preserve connectivity but can leave one or both replacement slots wound clockwise.
     * The frontier pass interprets link orientation in the Delaunay domain, whose live elements
     * are counter-clockwise, so normalize winding before constructing the replay-state link graph.
     *
     * @param {number[][]} positions Predicate-space UV positions.
     * @param {number[][]} triangles Triangle index triplets.
     * @returns {number[][]} Counter-clockwise triangle triplets.
     * @private
     */
    static #orientTrianglesCounterClockwise(positions, triangles) {
        return triangles.map((triangle) => {
            const first = positions[triangle[0]]
            const second = positions[triangle[1]]
            const third = positions[triangle[2]]
            return PlanarGeometry.signedTriangleArea2D(first, second, third) >= 0 ? triangle : [triangle[0], triangle[2], triangle[1]]
        })
    }

    /**
     * Builds the boundary Watson mesh in oriented classifier order, then remaps it onto the
     * independently stored edge-node order used by the live constrained mesh.
     *
     * @param {number[][]} boundaryUvs Stored mesh-boundary UVs.
     * @param {{boundaryBaseUvs?: number[][], boundaryInsertionOrder?: 'source'|'sum', geometryScale?: object}} options Replay options.
     * @returns {{triangles: number[][], triangleOrders: number[]}} Remapped boundary-base triangles.
     * @private
     */
    static #buildClassifierReplayBoundaryBaseTriangulation(boundaryUvs, options) {
        const classifierBoundaryUvs = options?.boundaryBaseUvs?.length === boundaryUvs.length ? options.boundaryBaseUvs : boundaryUvs
        const classifierBase = ReplayBoundaryTriangles.buildPrivateBaseTriangulation(classifierBoundaryUvs, classifierBoundaryUvs, {
            boundaryInsertionOrder: options?.boundaryInsertionOrder,
            geometryScale: options?.geometryScale
        })
        ReplayLinkIndex.release(classifierBase.replayState, false)
        return {
            triangles: ReplayInteriorInsertion.remapPolygonBoundaryTriangles(
                classifierBoundaryUvs,
                boundaryUvs,
                classifierBase.triangles
            ),
            triangleOrders: classifierBase.triangleOrders.slice()
        }
    }

    /**
     * Clones one replay state before mutating it with another insertion batch.
     *
     * @param {object} replayState Replay state to clone.
     * @returns {object} Deep-enough clone of replay mesh maps and mutable arrays.
     * @private
     */
    static #cloneReplayTriangulationState(replayState) {
        const clonedState = {
            links: CompactedReplayRemap.cloneDomain(replayState.links, (link) => ({
                ...link,
                triangleIds: link.triangleIds.slice()
            })),
            linkIdsByKey: ReplayLinkIndex.copyStoredIds(replayState),
            nodeLinks:
                replayState?.nodeLinks instanceof NodeLinkIncidence
                    ? replayState.nodeLinks.copyToMap()
                    : new Map(
                          [...(replayState?.nodeLinks ?? new Map()).entries()].map(([nodeIndex, linkIds]) => [nodeIndex, linkIds.slice()])
                      ),
            triangles: CompactedReplayRemap.cloneDomain(replayState.triangles, (triangle) => ({
                ...triangle,
                edgeIds: triangle.edgeIds.slice(),
                edgeOrientations: triangle.edgeOrientations.slice()
            })),
            deletedLinkIds: Array.isArray(replayState?.deletedLinkIds) ? replayState.deletedLinkIds.slice() : [],
            nextLinkId: Number.isInteger(replayState?.nextLinkId) ? replayState.nextLinkId : 1,
            nextTriangleId: Number.isInteger(replayState?.nextTriangleId) ? replayState.nextTriangleId : 1,
            computedCircleSelection: replayState?.computedCircleSelection?.clone?.() ?? null,
            auxiliaryVertexIndices: replayState?.auxiliaryVertexIndices ? new Set(replayState.auxiliaryVertexIndices) : null,
            squaredTolerance: replayState?.squaredTolerance
        }
        ReplayLinkIndex.rebuild(clonedState)
        return clonedState
    }

    /**
     * Removes non-frontier links that no live replay triangle references.
     *
     * @param {object} replayState Current replay state.
     * @returns {void}
     * @private
     */
    static #removeDanglingReplayStateFreeLinks(replayState) {
        // Map.forEach visits the links in their allocation order and skips the ones already removed, which
        // fixes the order of the reuse queue.
        replayState.links.forEach((link) => {
            if (!link.frontier && link.triangleIds.length === 0) {
                ReplayLinks.removeLink(replayState, link.id)
            }
        })
    }
}
