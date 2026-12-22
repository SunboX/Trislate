import { ElementDomain } from './element-domain.mjs'
import { ReplayFrontierCuts } from './replay-polygon-frontier-cuts.mjs'
import { ReplayTriangleGeometry } from './replay-triangle-utils.mjs'
import { ReplayStateExport } from './replay-state-export.mjs'
import { ReplayTriangles } from './cavity-state.mjs'
import { ReplayLinkIndex } from './replay-state-link-index.mjs'
import { ReplayLinks } from './link-replay.mjs'
import { CavityEdges } from './cavity-edge-workspace.mjs'
import { IntegerDataMap, integerDataMapEntries } from './integer-data-map.mjs'
import { PackedMap } from './packed-map.mjs'
import { insertReplayStateInternalEdges } from './replay-internal-edge-insertion.mjs'
import { GenerationMarks } from '../../triangulation/generation-marks.mjs'

/** Reconstructs the local polygon and connectivity around a replay insertion cavity. */
export class ReplayCavity {
    // Scratch owned by #isReplayNodeBoundToFrontier and #readEdgeIds; neither walk re-enters itself.
    static #edgeIds = [0, 0, 0]
    /** @type {number[]} */
    static #linkStack = []
    static #visitedLinks = new GenerationMarks()

    /**
     * Deletes a connected shot-circle cavity, optionally retaining node snapshots for diagnostics.
     * @param {number[][]} geometryPositions Insertion geometry in working UV space.
     * @param {import('./types.mjs').ReplayMesh} replayState Mutable link and triangle domain.
     * @param {number[]} point Inserted vertex in the same working UV space.
     * @param {number} seedTriangleId First element to remove from the Delaunay mesh.
     * @param {number[]} orderedCandidateTriangleIds Circle candidates in selection order.
     * @param {boolean} [captureDeletedNodes=true] Whether to snapshot deleted element IDs and their pre-deletion nodes.
     * @param {boolean} [orderedEdgesOnly=false] Whether to return only the traversal of the surviving boundary.
     * @returns {{orderedInfos: number[]}|{orderedEdges: Array<[number,boolean]>}|{loopEdges: IntegerDataMap, deletedTriangles: Set<number>|null,
     * deletedTriangleNodes: Map<number,number[]>|null}} Cavity boundary and any requested diagnostic snapshots. The ordered
     * traversal is given as signed link infos for physical link slots and as key/orientation pairs otherwise.
     */
    static collectCavityLoopEdges(
        geometryPositions,
        replayState,
        point,
        seedTriangleId,
        orderedCandidateTriangleIds,
        captureDeletedNodes = true,
        orderedEdgesOnly = false
    ) {
        const deletedTriangles = captureDeletedNodes ? new Set() : null
        const deletedTriangleNodes = captureDeletedNodes ? new Map() : null
        const loopEdges = orderedEdgesOnly ? CavityEdges.acquire(replayState) : new IntegerDataMap()
        try {
            const candidateTriangles = []
            for (const triangleId of orderedCandidateTriangleIds) {
                // A diagnostic read may publish a replacement domain, so every read follows the current one.
                const domain = replayState.triangles
                if (domain instanceof ElementDomain && !captureDeletedNodes) {
                    if (triangleId === seedTriangleId) {
                        continue
                    }
                } else {
                    // Diagnostic maps may publish or replace a triangle when the circle candidate is read, including the seed.
                    const triangle = domain.get(triangleId)
                    if (
                        !triangle ||
                        triangleId === seedTriangleId ||
                        !ReplayStateExport.hasReplayTriangleNodeSlots(replayState, triangle)
                    ) {
                        continue
                    }
                }
                candidateTriangles.push(triangleId)
            }

            ReplayCavity.#deleteCavityTriangle(seedTriangleId, replayState, deletedTriangles, deletedTriangleNodes, loopEdges)

            // Delaunay node insertion rescans the shot-circle list from its start after every
            // deletion, because each removed element toggles three loop links. Deleted entries are
            // marked in place instead of spliced out; `firstLive` skips the dead prefix only, so the
            // scan still visits the surviving candidates in their original selection order.
            let remaining = candidateTriangles.length
            let firstLive = 0
            let modified = true
            while (modified && remaining > 0) {
                modified = false

                for (let triangleIndex = firstLive; triangleIndex < candidateTriangles.length; triangleIndex += 1) {
                    const triangleId = candidateTriangles[triangleIndex]
                    if (triangleId === -1) {
                        continue
                    }
                    const domain = replayState.triangles
                    const page = domain instanceof ElementDomain && !captureDeletedNodes ? domain.page(triangleId) : null
                    if (page) {
                        const offset = (triangleId & 63) * 3
                        if (
                            !loopEdges.has(Math.abs(page[offset])) &&
                            !loopEdges.has(Math.abs(page[offset + 1])) &&
                            !loopEdges.has(Math.abs(page[offset + 2]))
                        ) {
                            continue
                        }
                    } else {
                        const triangle = domain.get(triangleId)
                        if (!triangle || !ReplayCavity.#triangleTouchesReplayLoopEdges(triangle, loopEdges)) {
                            continue
                        }
                    }

                    ReplayCavity.#deleteCavityTriangle(triangleId, replayState, deletedTriangles, deletedTriangleNodes, loopEdges)
                    candidateTriangles[triangleIndex] = -1
                    remaining -= 1
                    while (firstLive < candidateTriangles.length && candidateTriangles[firstLive] === -1) {
                        firstLive += 1
                    }
                    modified = true
                    break
                }
            }

            if (orderedEdgesOnly) {
                // Physical link slots snapshot as signed infos; an edited graph keeps its original key/value pairs.
                const orderedInfos = loopEdges.computedInfos()
                return orderedInfos ? { orderedInfos } : { orderedEdges: loopEdges.computedEntries() }
            }
            return { loopEdges, deletedTriangles, deletedTriangleNodes }
        } finally {
            if (orderedEdgesOnly) {
                loopEdges.release()
            }
        }
    }

    /**
     * Deletes one live cavity element and optionally records its pre-deletion nodes.
     * @param {number} triangleId Element ID being erased.
     * @param {import('./types.mjs').ReplayMesh} replayState Mutable link and triangle domain.
     * @param {Set<number>|null} deletedTriangles Optional deletion-order snapshot.
     * @param {Map<number,number[]>|null} deletedTriangleNodes Optional snapshot of element nodes before their links are changed.
     * @param {IntegerDataMap|CavityEdges} loopEdges Cavity boundary updated by the three oriented links.
     * @returns {void}
     */
    static #deleteCavityTriangle(triangleId, replayState, deletedTriangles, deletedTriangleNodes, loopEdges) {
        if (deletedTriangles?.has(triangleId)) {
            return
        }

        const domain = replayState.triangles
        if (!deletedTriangles && !deletedTriangleNodes && domain instanceof ElementDomain) {
            ReplayLinks.deleteTriangle(replayState, triangleId, loopEdges)
            return
        }
        const triangle = domain.get(triangleId)
        if (!triangle) {
            return
        }

        if (deletedTriangleNodes) {
            const triangleNodes = ReplayStateExport.resolveTriangleNodes(replayState, triangle)
            if (triangleNodes) {
                deletedTriangleNodes.set(triangleId, triangleNodes)
            }
        }

        deletedTriangles?.add(triangleId)
        ReplayLinks.deleteTriangle(replayState, triangleId, loopEdges)
    }

    /**
     * Reports whether one replay-cavity candidate touches the current loop-edge frontier.
     *
     * @param {{edgeIds: number[]}} triangle Candidate replay-state triangle.
     * @param {Map<number, boolean>} loopEdges Current replay-cavity loop-edge map.
     * @returns {boolean} `true` when the triangle shares one loop edge.
     * @private
     */
    static #triangleTouchesReplayLoopEdges(triangle, loopEdges) {
        return triangle.edgeIds.some((edgeId) => loopEdges.has(edgeId))
    }

    /**
     * Rebuilds one replay cavity through the direct-triangle and left-polygon remesh flow.
     *
     * The solver does not always reconnect the deleted cavity by fanning every boundary edge back to the
     * inserted point. Edges that fail the local orientation test are deferred to a left-polygon walk
     * and re-triangulated with the same simple-polygon splitter used by the frontier builder.
     *
     * @param {number[][]} positions Full raw UV position list.
     * @param {number[][]} geometryPositions Full geometry-position list used by replay predicates.
     * @param {object} replayState Current replay mesh state with the replay cavity already deleted.
     * @param {Map<number, boolean>} boundaryEdges Oriented cavity-boundary edges keyed by replay-state link id.
     * @param {number} pointIndex Inserted point index.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {boolean} [captureDetails=true] Whether to retain diagnostic edge and reuse-queue snapshots.
     * @param {Array<[number, boolean]>|null} [orderedBoundaryEdges=null] Snapshot of an ordinary insertion's transient map before release.
     * @param {number[]|null} [orderedBoundaryInfos=null] The same snapshot as signed link infos; takes precedence over `orderedBoundaryEdges`.
     * @returns {object|null} Requested diagnostics, or null for an ordinary insertion.
     * @internal
     */
    static rebuildCavityTriangulation(
        positions,
        geometryPositions,
        replayState,
        boundaryEdges,
        pointIndex,
        constrainedEdges,
        captureDetails = true,
        orderedBoundaryEdges = null,
        orderedBoundaryInfos = null
    ) {
        const point = positions[pointIndex]
        const debugReplay = ReplayTriangleGeometry.shouldDebugPoint(point)
        const deferredEdges = []
        const externalEdgeIds = []
        const replayDetails = captureDetails
            ? {
                  directTriangleEdgeIds: [],
                  directEdgeIds: [],
                  externalEdgeIds,
                  deletedLinkIdsBefore: Array.isArray(replayState.deletedLinkIds) ? replayState.deletedLinkIds.slice() : []
              }
            : null
        if (!replayDetails && !debugReplay) {
            // An ordinary insertion keeps only the deferred queues, so it needs no per-link decision record.
            if (orderedBoundaryInfos) {
                for (const boundaryInfo of orderedBoundaryInfos) {
                    ReplayTriangles.createCavityTriangle(
                        replayState,
                        geometryPositions,
                        boundaryInfo,
                        pointIndex,
                        deferredEdges,
                        externalEdgeIds
                    )
                }
            } else {
                // Both paths preserve hash map growth before enumerating its bucket chains.
                for (const [boundaryEdgeId, isPositive] of orderedBoundaryEdges ?? integerDataMapEntries(boundaryEdges)) {
                    const boundaryInfo = isPositive ? boundaryEdgeId : -boundaryEdgeId
                    ReplayTriangles.createCavityTriangle(
                        replayState,
                        geometryPositions,
                        boundaryInfo,
                        pointIndex,
                        deferredEdges,
                        externalEdgeIds
                    )
                }
            }
        } else {
            // Both paths preserve hash map growth before enumerating its bucket chains.
            const edgeEntries =
                orderedBoundaryInfos?.map((info) => [Math.abs(info), info > 0]) ??
                orderedBoundaryEdges ??
                integerDataMapEntries(boundaryEdges)
            for (const [boundaryEdgeId, isPositive] of edgeEntries) {
                const boundaryInfo = isPositive ? boundaryEdgeId : -boundaryEdgeId
                const boundaryLink = replayState.links.get(Math.abs(boundaryInfo))
                if (!boundaryLink) {
                    continue
                }

                const firstIndex = boundaryInfo > 0 ? boundaryLink.firstNode : boundaryLink.lastNode
                const secondIndex = boundaryInfo > 0 ? boundaryLink.lastNode : boundaryLink.firstNode
                // Triangle construction applies its normalized edge-distance
                // tests to every cavity link. An additional area-based segment test
                // incorrectly removes valid triangles when the face metric is small.
                const triangleDecision = ReplayLinks.createTriangleDecision(
                    replayState,
                    geometryPositions,
                    boundaryInfo,
                    pointIndex,
                    debugReplay
                )
                if (!triangleDecision) {
                    continue
                }

                if (triangleDecision.outcome === 'direct') {
                    const replayTriangle = captureDetails || debugReplay ? replayState.triangles.get(triangleDecision.triangleId) : null
                    if (replayDetails && replayTriangle != null) {
                        replayDetails.directTriangleEdgeIds.push(
                            ...replayTriangle.edgeIds.map((edgeId, edgeIndex) =>
                                replayTriangle.edgeOrientations[edgeIndex] ? edgeId : -edgeId
                            )
                        )
                    }
                    replayDetails?.directEdgeIds.push(boundaryEdgeId)
                    if (debugReplay) {
                        console.log(
                            '[replay-debug] direct',
                            JSON.stringify({
                                point: ReplayTriangleGeometry.formatDebugPoint(point),
                                edgeId: boundaryEdgeId,
                                triangleEdgeInfos:
                                    replayTriangle == null
                                        ? null
                                        : replayTriangle.edgeIds.map((edgeId, edgeIndex) =>
                                              replayTriangle.edgeOrientations[edgeIndex] ? edgeId : -edgeId
                                          ),
                                edge: [
                                    ReplayTriangleGeometry.formatDebugPoint(positions[firstIndex]),
                                    ReplayTriangleGeometry.formatDebugPoint(positions[secondIndex])
                                ],
                                triangle: triangleDecision.triangleNodes.map((vertexIndex) =>
                                    ReplayTriangleGeometry.formatDebugPoint(positions[vertexIndex])
                                )
                            })
                        )
                    }
                    continue
                }

                deferredEdges.push(boundaryInfo)
                if (triangleDecision.externalEdgeId > 0) {
                    externalEdgeIds.push(triangleDecision.externalEdgeId)
                }
                if (debugReplay) {
                    const externalLink = replayState.links.get(triangleDecision.externalEdgeId)
                    console.log(
                        '[replay-debug] deferred',
                        JSON.stringify({
                            point: ReplayTriangleGeometry.formatDebugPoint(point),
                            edgeId: boundaryEdgeId,
                            edge: [
                                ReplayTriangleGeometry.formatDebugPoint(positions[firstIndex]),
                                ReplayTriangleGeometry.formatDebugPoint(positions[secondIndex])
                            ],
                            externalEdge:
                                externalLink != null
                                    ? [
                                          ReplayTriangleGeometry.formatDebugPoint(positions[externalLink.firstNode]),
                                          ReplayTriangleGeometry.formatDebugPoint(positions[externalLink.lastNode])
                                      ]
                                    : null
                        })
                    )
                }
            }
        }

        if (externalEdgeIds.length > 0 || deferredEdges.length > 0) {
            ReplayCavity.meshDeferredEdges(
                positions,
                geometryPositions,
                replayState,
                pointIndex,
                constrainedEdges,
                deferredEdges,
                externalEdgeIds
            )
        }
        return replayDetails
    }

    /**
     * Remeshes the left polygons of the cavity links that the direct triangles had to leave out.
     *
     * Like the end of triangle construction, it first deletes a triangle on every external link and
     * then triangulates each distinct polygon once.
     * @param {number[][]} positions Full raw UV position list.
     * @param {number[][]} geometryPositions Full geometry-position list used by replay predicates.
     * @param {object} replayState Current replay mesh state with the direct triangles of the cavity in place.
     * @param {number} pointIndex Inserted point index.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {number[]} deferredEdges Signed infos of the deferred cavity links in cavity order.
     * @param {number[]} externalEdgeIds New link at the farther end of each deferred link.
     * @returns {void}
     */
    static meshDeferredEdges(positions, geometryPositions, replayState, pointIndex, constrainedEdges, deferredEdges, externalEdgeIds) {
        const point = positions[pointIndex]
        const debugReplay = ReplayTriangleGeometry.shouldDebugPoint(point)
        const deletedLoopEdges = new IntegerDataMap()
        for (const edgeId of externalEdgeIds) {
            ReplayLinks.deleteFirstTriangleTouchingEdge(replayState, edgeId, deletedLoopEdges)
        }
        ReplayLinks.cleanupLoopEdges(replayState, deletedLoopEdges)

        const meshedPolygonKeys = new Set()
        for (const boundaryInfo of deferredEdges) {
            const boundaryLink = replayState.links.get(Math.abs(boundaryInfo))
            // Triangle construction skips queued edges whose indexed slot is deleted.
            if (!boundaryLink || boundaryLink.deleted) {
                continue
            }

            const startEdge =
                boundaryInfo > 0 ? [boundaryLink.firstNode, boundaryLink.lastNode] : [boundaryLink.lastNode, boundaryLink.firstNode]
            const polygonVertices = ReplayLinks.collectLeftPolygonVerticesFromMesh(
                geometryPositions,
                replayState,
                constrainedEdges,
                startEdge
            )
            if (debugReplay) {
                console.log(
                    '[replay-debug] polygon',
                    JSON.stringify({
                        point: ReplayTriangleGeometry.formatDebugPoint(point),
                        startEdge: startEdge.map((vertexIndex) => ReplayTriangleGeometry.formatDebugPoint(positions[vertexIndex])),
                        polygon: polygonVertices.map((vertexIndex) => ReplayTriangleGeometry.formatDebugPoint(positions[vertexIndex]))
                    })
                )
            }
            if (polygonVertices.length < 3) {
                continue
            }

            const polygonKey = ReplayLinks.normalizePolygonCycleKey(polygonVertices)
            if (meshedPolygonKeys.has(polygonKey)) {
                continue
            }
            meshedPolygonKeys.add(polygonKey)

            const retainedPolygonLinks = ReplayFrontierCuts.retainPolygonLinkInfos(replayState, polygonVertices)
            ReplayLinks.cleanupPolygonLeftTriangles(replayState, polygonVertices, geometryPositions)

            ReplayFrontierCuts.meshPolygonWithFrontierCuts(
                replayState,
                geometryPositions,
                polygonVertices,
                (first, last) => ReplayTriangles.ensureLink(replayState, first, last, false),
                (triangle, links) => ReplayCavity.#addReplayPolygonTriangle(replayState, triangle, links, constrainedEdges),
                null,
                retainedPolygonLinks
            )
        }
    }

    /**
     * Proves constraint enforcement is a no-op after Delaunay vertex insertion on an owned Delaunay graph.
     * There are no fixed internal edges to insert. Both frontier adjustment passes
     * need either a negative incidence or an empty frontier. With two elements on every free
     * link, cleanup cannot remove an element or queue a deleted link either.
     * @param {import('./types.mjs').ReplayMesh} state Unpublished mesh owned by the current insertion.
     * @returns {boolean} Whether all three steps leave the graph unchanged.
     */
    static #isSettled(state) {
        const links = state.links
        let visited = 0
        for (let id = 1; id < state.nextLinkId; id++) {
            const link = links.get(id)
            if (!link || link.deleted) {
                continue
            }
            visited++
            if (link.fixed) {
                return false
            }
            if (link.frontier) {
                if (link.triangleIds.length !== 1 || ReplayCavity.#findReplayExternalTriangleOnFrontierEdge(state, link) > 0) {
                    return false
                }
            } else if (link.triangleIds.length !== 2) {
                return false
            }
        }
        return visited === links.size
    }

    /**
     * Applies the frontier-adjust pass to replayed constrained boundary edges.
     *
     * The solver does not stop after inserting replayed interior nodes. It removes triangles that sit on the
     * external side of constrained boundary edges and then remeshes the left polygon of any boundary
     * edge that became empty. Replaying that pass on the JS replay state fixes the remaining toroidal
     * corner diagonals that survive pure cavity reconstruction.
     *
     * @param {number[][]} positions Full raw UV position list.
     * @param {number[][]} geometryPositions Full geometry-position list used by replay predicates.
     * @param {object} replayState Current replay mesh state after all node insertions.
     * @param {Map<string, number[]>|null} boundaryEdgeOrder Prior allocation order, unused once live links exist.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {number} [firstSuperIndex=Number.POSITIVE_INFINITY] First live super-triangle node index, when present.
     * @param {boolean} [useExplicitBoundaryDirections=false] Whether boundary link directions are independent of stored link directions.
     * @returns {void}
     * @internal
     */
    static applyReplayFrontierAdjust(
        positions,
        geometryPositions,
        replayState,
        boundaryEdgeOrder,
        constrainedEdges,
        firstSuperIndex = Number.POSITIVE_INFINITY,
        useExplicitBoundaryDirections = false
    ) {
        if (
            firstSuperIndex === Number.POSITIVE_INFINITY &&
            replayState.triangles instanceof ElementDomain &&
            ReplayLinkIndex.isOwned(replayState) &&
            ReplayCavity.#isSettled(replayState)
        ) {
            return
        }
        insertReplayStateInternalEdges(geometryPositions, replayState, constrainedEdges, ReplayCavity.#meshReplayLeftPolygonOf)
        // Node exposes process.env through an interceptor; read the trace switch once per pass pair.
        const traceFrontierAdjust = globalThis.process?.env?.TRACE_CAD_FRONTIER_ADJUST === '1'
        const failedFrontierEdgeIds = []
        const skippedFrontierIds = new Set()
        const deletedLoopEdges = new IntegerDataMap()
        // Copy the active frontier links into a fresh packed map before the two
        // passes. Preserve this traversal order because the deletion sequence
        // determines which link IDs are recycled first.
        const frontierIds = PackedMap.selectKeys(replayState.links, (link) => link.frontier && !link.fixed)

        for (let pass = 0; pass < 2; pass += 1) {
            for (const linkId of frontierIds) {
                const frontierLink = replayState.links.get(linkId)
                const externalTriangleId = ReplayCavity.#findReplayExternalTriangleOnFrontierEdge(replayState, frontierLink)
                if (externalTriangleId > 0) {
                    if (traceFrontierAdjust) {
                        const externalTriangle = replayState.triangles.get(externalTriangleId)
                        console.error(
                            'TRACE_FRONTIER_DELETE',
                            JSON.stringify({
                                pass: pass + 1,
                                linkId,
                                nodes: [frontierLink.firstNode, frontierLink.lastNode],
                                externalTriangleId,
                                triangleNodes: externalTriangle
                                    ? ReplayStateExport.resolveTriangleNodes(replayState, externalTriangle)
                                    : null
                            })
                        )
                    }
                    ReplayLinks.deleteTriangle(replayState, externalTriangleId, deletedLoopEdges)
                }
            }

            ReplayLinks.cleanupLoopEdges(replayState, deletedLoopEdges)

            for (const linkId of frontierIds) {
                const frontierLink = replayState.links.get(linkId)
                if (!frontierLink || !frontierLink.frontier || frontierLink.fixed || frontierLink.triangleIds.length !== 0) {
                    continue
                }

                const storedEdgeNodes = [frontierLink.firstNode, frontierLink.lastNode]
                const isSuccess = ReplayCavity.#meshReplayLeftPolygonOf(
                    geometryPositions,
                    replayState,
                    constrainedEdges,
                    storedEdgeNodes,
                    skippedFrontierIds
                )
                if (traceFrontierAdjust) {
                    console.error('TRACE_FRONTIER_MESH', JSON.stringify({ pass: pass + 1, linkId, nodes: storedEdgeNodes, isSuccess }))
                }
                if (pass === 1 && !isSuccess) {
                    failedFrontierEdgeIds.push(linkId)
                }
            }
        }

        // Clean the mesh after every constraint pass, including insertions
        // that occur after all auxiliary nodes have been removed.
        // Use the live link graph, rather than pruning a reconstructed adjacency.
        ReplayCavity.#cleanupReplayStateFreeTriangles(replayState, firstSuperIndex)

        for (const frontierEdgeId of failedFrontierEdgeIds) {
            const frontierLink = replayState.links.get(frontierEdgeId)
            if (!frontierLink || frontierLink.triangleIds.length !== 0) {
                continue
            }

            ReplayCavity.#meshReplayLeftPolygonOf(
                geometryPositions,
                replayState,
                constrainedEdges,
                [frontierLink.firstNode, frontierLink.lastNode],
                skippedFrontierIds
            )
        }
    }

    /**
     * Applies one ordered frontier-adjust pass to a live triangle buffer.
     *
     * Adjust the active frontier after the initial boundary triangulation and
     * again after each batch of free vertices. Use the live mesh to identify
     * which triangles to remove. A reconstruction from the final connectivity
     * would lose the insertion and deletion order.
     *
     * @param {number[][]} positions Full raw UV position list.
     * @param {number[][]} geometryPositions Full geometry-position list used by replay predicates.
     * @param {number[][]} triangles Current triangle triplets.
     * @param {number[]} triangleOrders Ordered triangle order ids aligned with `triangles`.
     * @param {Map<string, number[]>} boundaryEdgeOrder Boundary-edge key to ordered `[firstIndex, secondIndex]` map.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @returns {{triangles: number[][], triangleOrders: number[]}} Frontier-adjusted triangles plus ordered order ids.
     * @internal
     */
    static applyFrontierAdjustToTriangulation(
        positions,
        geometryPositions,
        triangles,
        triangleOrders,
        boundaryEdgeOrder,
        constrainedEdges
    ) {
        if (triangles.length === 0) {
            return {
                triangles,
                triangleOrders
            }
        }

        const orderedTriangles = triangles
            .map((triangle, index) => ({
                triangle: triangle.slice(),
                triangleOrder: triangleOrders?.[index] ?? index + 1,
                originalIndex: index
            }))
            .sort((left, right) => left.triangleOrder - right.triangleOrder || left.originalIndex - right.originalIndex)
        const replayState = ReplayTriangles.createPrivateState(
            orderedTriangles.map((entry) => entry.triangle),
            constrainedEdges,
            null,
            orderedTriangles.map((entry) => entry.triangleOrder),
            boundaryEdgeOrder
        )
        ReplayCavity.applyReplayFrontierAdjust(positions, geometryPositions, replayState, boundaryEdgeOrder, constrainedEdges)
        ReplayLinkIndex.release(replayState, false)
        return ReplayStateExport.exportTriangulation(replayState)
    }

    /**
     * Finds the first replay-state triangle that sits on the external side of one frontier edge.
     *
     * Looks up incident triangles using the retained frontier link ID.
     * @param {import('./types.mjs').ReplayMesh} replayState Current replay mesh.
     * @param {import('./types.mjs').ReplayLink|undefined} frontierLink Indexed link at the retained ID.
     * @returns {number} First incident triangle with a reversed use of the link, or -1 if absent.
     */
    static #findReplayExternalTriangleOnFrontierEdge(replayState, frontierLink) {
        if (!frontierLink) {
            return -1
        }

        for (const triangleId of frontierLink.triangleIds) {
            // A private element still stored as signed links answers this read-only query directly.
            // ElementDomain.get would otherwise materialize a mutable record for every frontier element.
            const domain = replayState.triangles
            const page = domain instanceof ElementDomain ? domain.page(triangleId) : null
            if (page) {
                const offset = (triangleId & 63) * 3
                for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
                    const signedLink = page[offset + edgeIndex]
                    if (signedLink === -frontierLink.id) {
                        return triangleId
                    }
                }
                continue
            }
            const triangle = domain.get(triangleId)
            if (!triangle) {
                continue
            }

            for (let edgeIndex = 0; edgeIndex < triangle.edgeIds.length; edgeIndex += 1) {
                if (triangle.edgeIds[edgeIndex] !== frontierLink.id) {
                    continue
                }

                if (!triangle.edgeOrientations[edgeIndex]) {
                    return triangleId
                }
            }
        }

        return -1
    }

    /**
     * Re-meshes the material-side polygon that stays on the left of one replay-state frontier edge.
     *
     * @param {number[][]} geometryPositions Full geometry-position list used by replay predicates.
     * @param {object} replayState Current replay mesh state.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {number[]} boundaryEdgeNodes Ordered `[firstIndex, secondIndex]` frontier-edge nodes.
     * @param {Set<number>|null} [skippedFrontierIds=null] Frontiers excluded after intersection correction.
     * @returns {boolean} `true` when one valid left polygon was collected and re-triangulated.
     * @private
     */
    static #meshReplayLeftPolygonOf(geometryPositions, replayState, constrainedEdges, boundaryEdgeNodes, skippedFrontierIds = null) {
        const startLinkId = ReplayLinkIndex.findStoredId(replayState, boundaryEdgeNodes[0], boundaryEdgeNodes[1])
        if (skippedFrontierIds?.has(startLinkId)) {
            return true
        }
        if (startLinkId === undefined) {
            return false
        }

        const polygonVertices = ReplayLinks.collectLeftPolygonVerticesFromMesh(
            geometryPositions,
            replayState,
            constrainedEdges,
            boundaryEdgeNodes,
            skippedFrontierIds
        )
        if (polygonVertices.length < 3) {
            return false
        }
        if (globalThis.process?.env?.TRACE_CAD_FRONTIER_ADJUST === '1') {
            console.error('TRACE_FRONTIER_POLYGON', JSON.stringify({ boundaryEdgeNodes, polygonVertices }))
        }
        // Left-side polygon triangulation removes the old polygon interior before
        // inserting its replacement triangles; retaining both layers corrupts adjacency.
        const retainedPolygonLinks = ReplayFrontierCuts.retainPolygonLinkInfos(replayState, polygonVertices)
        ReplayLinks.cleanupPolygonLeftTriangles(replayState, polygonVertices, geometryPositions)

        ReplayFrontierCuts.meshPolygonWithFrontierCuts(
            replayState,
            geometryPositions,
            polygonVertices,
            (first, last) => ReplayTriangles.ensureLink(replayState, first, last, false),
            (triangle, links) => ReplayCavity.#addReplayPolygonTriangle(replayState, triangle, links, constrainedEdges),
            skippedFrontierIds,
            retainedPolygonLinks
        )
        return true
    }

    /**
     * Peels free triangles that are not connected to the constrained frontier at both ends.
     *
     * Cleanup follows reconstruction of the frontier polygons. It removes stale
     * triangles overlapped by a replacement polygon and recursively clears triangles exposed beside
     * auxiliary super nodes.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number} firstSuperIndex First live super-triangle node index, or positive infinity when auxiliary nodes are absent.
     * @returns {void}
     * @private
     */
    static #cleanupReplayStateFreeTriangles(replayState, firstSuperIndex) {
        // Node exposes process.env through an interceptor; read the trace switch once per cleanup.
        const traceFrontierAdjust = globalThis.process?.env?.TRACE_CAD_FRONTIER_ADJUST === '1'
        while (true) {
            const loopEdges = new IntegerDataMap()
            const triangleIdsToDelete = new Set()
            const freeLinkIds = PackedMap.selectKeys(replayState.links, (link) => link.triangleIds.length <= 1)

            for (const freeEdgeId of freeLinkIds) {
                const freeEdge = replayState.links.get(freeEdgeId)
                if (freeEdge?.frontier && !freeEdge.fixed) {
                    continue
                }
                if (!freeEdge || freeEdge.triangleIds.length === 0) {
                    loopEdges.set(freeEdgeId, true)
                    continue
                }

                const triangleId = freeEdge.triangleIds[0]
                const triangleEdgeIds = ReplayCavity.#readEdgeIds(replayState, triangleId)
                if (!triangleEdgeIds) {
                    continue
                }
                const freeEdgeIndex = triangleEdgeIds.indexOf(freeEdgeId)
                if (freeEdgeIndex < 0) {
                    continue
                }
                // The scratch triplet is reused by the frontier walks below, so keep the two other links now.
                const otherEdgeIds = [triangleEdgeIds[(freeEdgeIndex + 1) % 3], triangleEdgeIds[(freeEdgeIndex + 2) % 3]]

                let cannotBeRemoved = true
                for (let otherOffset = 1; otherOffset <= 2 && cannotBeRemoved; otherOffset += 1) {
                    const otherEdgeId = otherEdgeIds[otherOffset - 1]
                    const otherEdge = replayState.links.get(otherEdgeId)
                    if (!otherEdge || otherEdge.triangleIds.length < 2) {
                        cannotBeRemoved = false
                        break
                    }

                    for (const adjacentTriangleId of otherEdge.triangleIds) {
                        if (adjacentTriangleId === triangleId) {
                            continue
                        }
                        // Read the triangle nodes directly from the page without exposing the record.
                        const adjacentNodes = ReplayStateExport.resolveElementNodes(replayState, adjacentTriangleId)
                        if (
                            adjacentNodes?.some((nodeIndex) =>
                                replayState.auxiliaryVertexIndices
                                    ? replayState.auxiliaryVertexIndices.has(nodeIndex)
                                    : nodeIndex >= firstSuperIndex && nodeIndex < firstSuperIndex + 3
                            )
                        ) {
                            cannotBeRemoved = false
                            break
                        }
                    }
                }
                if (cannotBeRemoved) {
                    continue
                }

                const firstConnected = ReplayCavity.#isReplayNodeBoundToFrontier(replayState, freeEdge.firstNode, freeEdgeId)
                const lastConnected = ReplayCavity.#isReplayNodeBoundToFrontier(replayState, freeEdge.lastNode, freeEdgeId)
                if (!firstConnected || !lastConnected) {
                    triangleIdsToDelete.add(triangleId)
                    if (traceFrontierAdjust) {
                        console.error(
                            'TRACE_FRONTIER_CLEANUP_DELETE',
                            JSON.stringify({
                                freeEdgeId,
                                freeEdgeNodes: [freeEdge.firstNode, freeEdge.lastNode],
                                triangleId,
                                triangleNodes: ReplayStateExport.resolveElementNodes(replayState, triangleId),
                                firstConnected,
                                lastConnected
                            })
                        )
                    }
                }
            }

            if (triangleIdsToDelete.size === 0) {
                ReplayLinks.cleanupLoopEdges(replayState, loopEdges)
                return
            }

            for (const [triangleId] of ReplayStateExport.orderEntriesByPackedMap(
                [...triangleIdsToDelete].map((candidateTriangleId) => [candidateTriangleId, true])
            )) {
                ReplayLinks.deleteTriangle(replayState, triangleId, loopEdges)
            }
            ReplayLinks.cleanupLoopEdges(replayState, loopEdges)
        }
    }

    /**
     * Reports whether one endpoint can reach any constrained link through incident live triangles.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number} referenceNodeId Endpoint whose local edge fan is traversed.
     * @param {number} referenceLinkId Starting free link id.
     * @returns {boolean} `true` when the local fan reaches a frontier link.
     * @private
     */
    static #isReplayNodeBoundToFrontier(replayState, referenceNodeId, referenceLinkId) {
        // The walk owns both scratch structures until it returns; nothing it calls walks again.
        const linkStack = ReplayCavity.#linkStack
        linkStack.length = 0
        linkStack.push(referenceLinkId)
        const visitedLinks = ReplayCavity.#visitedLinks.begin()
        while (linkStack.length > 0) {
            const currentLinkId = linkStack.pop()
            const currentLink = replayState.links.get(currentLinkId)
            if (!currentLink || currentLink.triangleIds.length === 0) {
                return false
            }

            for (const triangleId of currentLink.triangleIds) {
                const edgeIds = ReplayCavity.#readEdgeIds(replayState, triangleId)
                if (!edgeIds) {
                    continue
                }
                for (const edgeId of edgeIds) {
                    if (edgeId === currentLinkId) {
                        continue
                    }
                    const edge = replayState.links.get(edgeId)
                    if (!edge || (edge.firstNode !== referenceNodeId && edge.lastNode !== referenceNodeId)) {
                        continue
                    }
                    // The solver treats every non-free slot as bound, including a deleted slot
                    // still referenced by a triangle made from retained polygon links.
                    if (edge.frontier || edge.deleted) {
                        return true
                    }
                    if (!visitedLinks.has(edgeId)) {
                        visitedLinks.add(edgeId)
                        linkStack.push(edgeId)
                    }
                }
            }
        }
        return false
    }

    /**
     * Reads the three link IDs of a live element without handing out the record of a page-stored element.
     * A page triplet holds signed links whose absolute values are the record's `edgeIds`.
     * @param {object} replayState Current replay mesh state.
     * @param {number} triangleId Element ID.
     * @returns {number[]|null} The element's link IDs in edge order, or null when it is not live. A page-stored
     * element is returned in a shared scratch triplet that the next read overwrites.
     */
    static #readEdgeIds(replayState, triangleId) {
        const domain = replayState.triangles
        const page = domain instanceof ElementDomain ? domain.page(triangleId) : null
        if (!page) {
            return domain.get(triangleId)?.edgeIds ?? null
        }
        const offset = (triangleId & 63) * 3
        const edgeIds = ReplayCavity.#edgeIds
        edgeIds[0] = Math.abs(page[offset])
        edgeIds[1] = Math.abs(page[offset + 1])
        edgeIds[2] = Math.abs(page[offset + 2])
        return edgeIds
    }

    /**
     * Inserts polygon triangles, preserving existing elementary edge orientation.
     * @param {object} state Shared replay mesh.
     * @param {number[]} triangle Circle binding nodes.
     * @param {number[]|undefined} links Signed elementary links, when supplied.
     * @param {Set<string>} constraints Original boundary keys.
     * @returns {number} Allocated triangle ID.
     */
    static #addReplayPolygonTriangle(state, triangle, links, constraints) {
        if (links) {
            return ReplayTriangles.addTriangleFromEdgeInfos(
                state,
                links.map(Math.abs),
                links.map((info) => info > 0),
                null,
                triangle
            )
        }
        return ReplayTriangles.addTriangleFromNodes(state, triangle, constraints)
    }
}
