import { NodeLinkIncidence } from './node-incidence.mjs'
import { ElementDomain, LiveReplayCleanup } from './element-domain.mjs'
import { BoundaryConstraintEdges, ReplayLinkIndex } from './boundary-constraint-edges.mjs'
import { ReplayLinks } from './link-replay.mjs'
import { IndexedLinkMap, PackedMap } from './packed-tables.mjs'
import { MeshingFailure } from '../../triangulation/frontier.mjs'
import { CavityEdges } from './cavity-edge-workspace.mjs'

/** @import { ReplayMesh, DeferredCavityEdges, ReplayLink } from './types.mjs' */

/** Allocates ordered replay links and triangles and synchronizes their graph. */
export class ReplayTriangles {
    /**
     * Builds one ordered replay mesh state from live triangles plus surviving free links.
     *
     * @param {number[][]} triangles Current live triangle triplets.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {Map<string, number[]>|null} [replayFreeLinks=null] Persistent replay-only free links.
     * @param {number[]|null} [triangleOrders=null] Ordered element ids aligned with `triangles`.
     * @param {Map<string, number[]>|null} [boundaryEdgeOrder=null] Frontier-link allocation order.
     * @returns {ReplayMesh} Replay mesh state with the compatibility link index materialized.
     * @internal
     */
    static createState(triangles, constrainedEdges, replayFreeLinks = null, triangleOrders = null, boundaryEdgeOrder = null) {
        const state = ReplayTriangles.createPrivateState(triangles, constrainedEdges, replayFreeLinks, triangleOrders, boundaryEdgeOrder)
        return ReplayLinkIndex.release(state)
    }

    /**
     * Allocates constraints and triangles in a mesh owned exclusively by the triangulator.
     * @param {number[][]} triangles Triangle node indices in the supplied triangulation order.
     * @param {Set<string>} constrainedEdges Undirected edge keys that must remain on the frontier.
     * @param {Map<string, number[]>|null} replayFreeLinks Previously allocated links without incident triangles.
     * @param {number[]|null|undefined} triangleOrders Requested IDs for the input triangles when available.
     * @param {Map<string, number[]>|null|undefined} boundaryEdgeOrder Directed boundary node pairs, in link allocation order.
     * @returns {ReplayMesh} Mutable replay state with independent link and triangle indexes, free IDs, and allocation counters.
     */
    static createPrivateState(triangles, constrainedEdges, replayFreeLinks, triangleOrders, boundaryEdgeOrder) {
        const replayState = {
            links: new IndexedLinkMap(),
            linkIdsByKey: new Map(),
            nodeLinks: new Map(),
            triangles: new PackedMap(),
            deletedLinkIds: [],
            nextLinkId: 1,
            nextTriangleId: 1
        }
        ReplayLinkIndex.rebuild(replayState, true)

        // Reserve frontier links before allocating triangle links. Assign
        // identifiers in insertion order, including links shared by later triangles.
        if (boundaryEdgeOrder instanceof Map) {
            for (const [key, orderedNodes] of boundaryEdgeOrder.entries()) {
                if (!constrainedEdges.has(key) || !Array.isArray(orderedNodes) || orderedNodes.length < 2) {
                    continue
                }

                ReplayTriangles.ensureLink(replayState, orderedNodes[0], orderedNodes[1], true)
            }
        }

        const usedTriangleOrders = new Set()
        for (let triangleIndex = 0; triangleIndex < triangles.length; triangleIndex += 1) {
            const requestedTriangleOrder =
                Array.isArray(triangleOrders) && Number.isInteger(triangleOrders[triangleIndex]) && triangleOrders[triangleIndex] > 0
                    ? triangleOrders[triangleIndex]
                    : null
            const triangleOrder =
                requestedTriangleOrder !== null && !usedTriangleOrders.has(requestedTriangleOrder) ? requestedTriangleOrder : null
            if (triangleOrder !== null) {
                usedTriangleOrders.add(triangleOrder)
            }
            ReplayTriangles.addTriangleFromNodes(replayState, triangles[triangleIndex], constrainedEdges, triangleOrder)
        }

        if (replayFreeLinks instanceof Map) {
            for (const [firstIndex, secondIndex] of replayFreeLinks.values()) {
                ReplayTriangles.ensureLink(
                    replayState,
                    firstIndex,
                    secondIndex,
                    constrainedEdges.has(BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex))
                )
            }
        }

        return replayState
    }

    /**
     * Ensures a replay link exists and returns its signed ID in the requested direction.
     *
     * @param {{links: Map<number, {id: number, firstNode: number, lastNode: number, frontier: boolean, triangleIds: number[]}>, linkIdsByKey: Map<string, number>, nodeLinks: Map<number, number[]>, deletedLinkIds?: number[], nextLinkId: number}} replayState Current replay mesh state.
     * @param {number} firstIndex Link start node.
     * @param {number} secondIndex Link end node.
     * @param {boolean} isFrontier Whether the link is constrained.
     * @returns {number} Signed replay-state link info.
     * @internal
     */
    static ensureLink(replayState, firstIndex, secondIndex, isFrontier) {
        const existingId = ReplayLinkIndex.resolveId(replayState, firstIndex, secondIndex)
        if (existingId != null) {
            const existingLink = replayState.links.get(existingId)
            if (existingLink) {
                if (isFrontier) {
                    existingLink.frontier = true
                }

                return existingLink.firstNode === firstIndex && existingLink.lastNode === secondIndex ? existingId : -existingId
            }
        }

        const queued = Array.isArray(replayState.deletedLinkIds) && replayState.deletedLinkIds.length > 0
        const nextLinkId = queued ? replayState.deletedLinkIds.shift() : replayState.nextLinkId
        replayState.nextLinkId = Math.max(replayState.nextLinkId, nextLinkId + 1)
        const fixed = ReplayTriangles.#isFixedEdge(replayState, firstIndex, secondIndex)
        let link
        if (replayState.links instanceof IndexedLinkMap) {
            link = ReplayTriangles.#storeIndexedLink(replayState.links, nextLinkId, queued, firstIndex, secondIndex, isFrontier, fixed)
        } else {
            // Other link maps never add the `deleted` field, so their records keep six fields.
            link = {
                id: nextLinkId,
                firstNode: firstIndex,
                lastNode: secondIndex,
                frontier: isFrontier,
                fixed,
                triangleIds: ReplayTriangles.#emptyIncidence()
            }
            replayState.links.set(nextLinkId, link)
        }
        LiveReplayCleanup.recordReplayLinkAllocation(replayState, link)
        ReplayLinkIndex.register(replayState, link, true)
        if (replayState.nodeLinks instanceof NodeLinkIncidence) {
            replayState.nodeLinks.append(firstIndex, nextLinkId, 0)
            if (secondIndex !== firstIndex) {
                replayState.nodeLinks.append(secondIndex, nextLinkId, 1)
            }
        } else {
            ReplayLinks.appendMeshNodeEdge(replayState.nodeLinks, firstIndex, nextLinkId)
            ReplayLinks.appendMeshNodeEdge(replayState.nodeLinks, secondIndex, nextLinkId)
        }
        return nextLinkId
    }

    /**
     * Allocates a free link that is known to be absent from a private mesh with indexed links.
     *
     * Unlike `ensureLink` it neither looks the endpoint pair up nor reports the link to an incremental cleanup.
     * @param {import('./types.mjs').ReplayMesh} replayState Private mesh with indexed links, endpoint chains and a reuse queue.
     * @param {number} firstIndex Link start node.
     * @param {number} secondIndex Link end node, different from the start node.
     * @returns {number} Positive link ID, whose sign stands for the given direction.
     */
    static addIndexedLink(replayState, firstIndex, secondIndex) {
        const queue = replayState.deletedLinkIds
        const recycled = queue.length > 0
        const linkId = recycled ? queue.shift() : replayState.nextLinkId
        if (linkId >= replayState.nextLinkId) {
            replayState.nextLinkId = linkId + 1
        }
        const fixed = ReplayTriangles.#isFixedEdge(replayState, firstIndex, secondIndex)
        ReplayTriangles.#storeIndexedLink(replayState.links, linkId, recycled, firstIndex, secondIndex, false, fixed)
        replayState.nodeLinks.appendPair(firstIndex, secondIndex, linkId)
        return linkId
    }

    /**
     * Reports whether an endpoint pair was registered as a fixed interior constraint.
     * @param {object} replayState Current replay mesh state.
     * @param {number} firstIndex Link start node.
     * @param {number} secondIndex Link end node.
     * @returns {boolean} Whether the link between both nodes is fixed.
     */
    static #isFixedEdge(replayState, firstIndex, secondIndex) {
        const fixedEdgeKeys = replayState.fixedEdgeKeys
        return fixedEdgeKeys && fixedEdgeKeys.size !== 0
            ? fixedEdgeKeys.has(BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)) === true
            : false
    }

    /**
     * Stores the new link of an allocated ID in its indexed slot and registers it in the live domain.
     *
     * Take the first queued ID and overwrite its slot in the indexed map.
     * Readers holding the ID then see the replacement link.
     * Reusing the slot's record has the same effect without allocating a record and an element list.
     * Once its ID is queued, only reads through `links.get(id)` can reach the record, and they resolve to
     * the new link of that ID. Its element list is empty, as mesh link removal requires.
     * @param {IndexedLinkMap} links Indexed link storage.
     * @param {number} id Allocated link ID.
     * @param {boolean} recycled Whether the ID came from the queue of removed links.
     * @param {number} firstIndex Link start node.
     * @param {number} secondIndex Link end node.
     * @param {boolean} isFrontier Whether the link is constrained.
     * @param {boolean} fixed Whether the link is a fixed boundary link.
     * @returns {import('./types.mjs').ReplayLink} Live record now held by the slot.
     */
    static #storeIndexedLink(links, id, recycled, firstIndex, secondIndex, isFrontier, fixed) {
        let link = recycled ? links.get(id) : undefined
        if (link !== undefined && link.deleted === true && link.id === id && link.triangleIds.length === 0) {
            link.firstNode = firstIndex
            link.lastNode = secondIndex
            link.frontier = isFrontier
            link.fixed = fixed
        } else {
            // IndexedLinkMap.set stores `deleted` as the seventh field of every link. Declaring it in the
            // literal keeps the same field order without a separate out-of-object property store per link.
            link = {
                id,
                firstNode: firstIndex,
                lastNode: secondIndex,
                frontier: isFrontier,
                fixed,
                triangleIds: ReplayTriangles.#emptyIncidence(),
                deleted: false
            }
        }
        links.set(id, link)
        return link
    }

    /**
     * Creates the empty element list of a new link with room for its two possible elements.
     *
     * Each link has at most two incident triangles. The first `push` on an empty array literal makes
     * the engine reserve a much larger growth block, whereas removing two elements from a two-element array
     * keeps its two slots. The result is an ordinary empty array either way.
     *
     * @returns {number[]} New empty array owned by the link.
     */
    static #emptyIncidence() {
        const incidence = [0, 0]
        incidence.pop()
        incidence.pop()
        return incidence
    }

    /**
     * Adds one replay-state triangle from node triplets through ordered link reuse.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number[]} triangle Triangle node triplet.
     * @param {Set<string>} constrainedEdges Stable constrained boundary-edge keys.
     * @param {number|null} [triangleId=null] Optional ordered element id to preserve.
     * @returns {number} Replay-state triangle id.
     * @internal
     */
    static addTriangleFromNodes(replayState, triangle, constrainedEdges, triangleId = null) {
        const firstEdgeInfo = ReplayTriangles.ensureLink(
            replayState,
            triangle[0],
            triangle[1],
            constrainedEdges.has(BoundaryConstraintEdges.edgeKey(triangle[0], triangle[1]))
        )
        const secondEdgeInfo = ReplayTriangles.ensureLink(
            replayState,
            triangle[1],
            triangle[2],
            constrainedEdges.has(BoundaryConstraintEdges.edgeKey(triangle[1], triangle[2]))
        )
        const thirdEdgeInfo = ReplayTriangles.ensureLink(
            replayState,
            triangle[2],
            triangle[0],
            constrainedEdges.has(BoundaryConstraintEdges.edgeKey(triangle[2], triangle[0]))
        )
        return ReplayTriangles.addTriangleFromEdgeValues(
            replayState,
            Math.abs(firstEdgeInfo),
            firstEdgeInfo > 0,
            Math.abs(secondEdgeInfo),
            secondEdgeInfo > 0,
            Math.abs(thirdEdgeInfo),
            thirdEdgeInfo > 0,
            triangleId,
            triangle
        )
    }

    /**
     * Adds one replay-state triangle from scalar edge values without transient mapped arrays.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number} firstEdgeId First edge ID.
     * @param {boolean} firstOrientation First edge orientation.
     * @param {number} secondEdgeId Second edge ID.
     * @param {boolean} secondOrientation Second edge orientation.
     * @param {number} thirdEdgeId Third edge ID.
     * @param {boolean} thirdOrientation Third edge orientation.
     * @param {number|null} [requestedTriangleId=null] Requested positive triangle ID.
     * @param {number[]|null} [circleNodes=null] Add-triangle node order.
     * @returns {number} Allocated replay triangle ID.
     */
    static addTriangleFromEdgeValues(
        replayState,
        firstEdgeId,
        firstOrientation,
        secondEdgeId,
        secondOrientation,
        thirdEdgeId,
        thirdOrientation,
        requestedTriangleId = null,
        circleNodes = null
    ) {
        const triangleId = ReplayTriangles.#appendTriangle(
            replayState,
            firstEdgeId,
            firstOrientation,
            secondEdgeId,
            secondOrientation,
            thirdEdgeId,
            thirdOrientation,
            requestedTriangleId
        )
        const selection = replayState.computedCircleSelection
        let circleBound
        if (Array.isArray(circleNodes) && circleNodes.length === 3) {
            // A selector binds the triplet's values without a record; other selectors receive the triplet.
            circleBound =
                typeof selection?.bindNodeValues === 'function'
                    ? selection.bindNodeValues(triangleId, circleNodes[0], circleNodes[1], circleNodes[2], circleNodes)
                    : selection?.bindTriangleNodes?.(triangleId, circleNodes)
        } else {
            circleBound = selection?.bindTriangle?.(replayState, triangleId)
        }
        if (circleBound === false) {
            // Triangle insertion allocates an element first, then triangle removal
            // detaches it if circumcircle registration fails. Its ID and links remain allocated.
            ReplayLinks.deleteTriangle(replayState, triangleId)
        }
        return triangleId
    }

    /**
     * Adds one replay-state triangle whose circle nodes are given as scalars, in triangle insertion order.
     * Equivalent to `addTriangleFromEdgeValues(..., null, [firstNode, secondNode, thirdNode])` without the triplet.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number} firstEdgeId First edge ID.
     * @param {boolean} firstOrientation First edge orientation.
     * @param {number} secondEdgeId Second edge ID.
     * @param {boolean} secondOrientation Second edge orientation.
     * @param {number} thirdEdgeId Third edge ID.
     * @param {boolean} thirdOrientation Third edge orientation.
     * @param {number} firstNode First circle node.
     * @param {number} secondNode Second circle node.
     * @param {number} thirdNode Third circle node.
     * @returns {number} Allocated replay triangle ID; the element is already removed again if its circle was rejected.
     */
    static addTriangleFromNodeValues(
        replayState,
        firstEdgeId,
        firstOrientation,
        secondEdgeId,
        secondOrientation,
        thirdEdgeId,
        thirdOrientation,
        firstNode,
        secondNode,
        thirdNode
    ) {
        const triangleId = ReplayTriangles.#appendTriangle(
            replayState,
            firstEdgeId,
            firstOrientation,
            secondEdgeId,
            secondOrientation,
            thirdEdgeId,
            thirdOrientation,
            null
        )
        const selection = replayState.computedCircleSelection
        const circleBound =
            typeof selection?.bindNodeValues === 'function'
                ? selection.bindNodeValues(triangleId, firstNode, secondNode, thirdNode)
                : selection?.bindTriangleNodes?.(triangleId, [firstNode, secondNode, thirdNode])
        if (circleBound === false) {
            // Triangle insertion allocates an element first, then triangle removal
            // detaches it if circumcircle registration fails. Its ID and links remain allocated.
            ReplayLinks.deleteTriangle(replayState, triangleId)
        }
        return triangleId
    }

    /**
     * Classifies the inserted node against one oriented cavity link, as triangle construction does.
     *
     * The signed distances of the node from the link's two half-planes use the normalized link direction
     * (2D norm); either one within parameter tolerance rejects the link.
     *
     * @param {number[][]} positions Full geometry-position list.
     * @param {number} firstIndex Start node of the oriented cavity link.
     * @param {number} secondIndex End node of the oriented cavity link.
     * @param {number} pointIndex Inserted node.
     * @returns {-1|0|1} `1` for a direct triangle, `-1` for a deferred link, `0` for a degenerate link or a node on it.
     */
    static classifyCavityEdge(positions, firstIndex, secondIndex, pointIndex) {
        const first = positions[firstIndex]
        const second = positions[secondIndex]
        const point = positions[pointIndex]
        const edgeX = second[0] - first[0]
        const edgeY = second[1] - first[1]
        // Evaluate the 2D length with explicit products and a square root.
        // This preserves the order of operations and avoids Math.hypot's rescaling overhead.
        const edgeLength = Math.sqrt(edgeX * edgeX + edgeY * edgeY)
        if (edgeLength < 1e-9) {
            return 0
        }

        const directionX = edgeX / edgeLength
        const directionY = edgeY / edgeLength
        const distance12 = (first[0] - point[0]) * directionY - (first[1] - point[1]) * directionX
        const distance23 = directionX * (point[1] - second[1]) - directionY * (point[0] - second[0])
        if (Math.abs(distance12) < 1e-9 || Math.abs(distance23) < 1e-9) {
            return 0
        }
        return distance12 > 0 && distance23 > 0 ? 1 : -1
    }

    /**
     * Chooses the external link of a deferred cavity link: the new link at the link end farther from the node.
     *
     * @param {number[][]} positions Full geometry-position list.
     * @param {number} firstIndex Start node of the oriented cavity link.
     * @param {number} secondIndex End node of the oriented cavity link.
     * @param {number} pointIndex Inserted node.
     * @param {number} firstLinkInfo Signed link from the node to the start node.
     * @param {number} lastLinkInfo Signed link from the end node to the node.
     * @returns {number} Unsigned ID of the chosen external link.
     */
    static deferredExternalLinkId(positions, firstIndex, secondIndex, pointIndex, firstLinkInfo, lastLinkInfo) {
        const first = positions[firstIndex]
        const second = positions[secondIndex]
        const point = positions[pointIndex]
        const firstDistanceSquared = (first[0] - point[0]) ** 2 + (first[1] - point[1]) ** 2
        const secondDistanceSquared = (second[0] - point[0]) ** 2 + (second[1] - point[1]) ** 2
        return firstDistanceSquared > secondDistanceSquared ? Math.abs(firstLinkInfo) : Math.abs(lastLinkInfo)
    }

    /**
     * Reconnects one cavity link to the inserted node for an ordinary insertion without diagnostics.
     *
     * This is `ReplayLinks.createTriangleDecision` with its result written to the caller's queues instead of
     * a decision record: a direct triangle is added in place, a deferred link is appended to `deferredEdges`
     * and its positive external link to `externalEdgeIds`. A missing or degenerate link changes nothing.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number[][]} positions Full geometry-position list.
     * @param {number} boundaryInfo Signed cavity link info.
     * @param {number} pointIndex Inserted node.
     * @param {number[]} deferredEdges Deferred signed link infos, appended in cavity order.
     * @param {number[]} externalEdgeIds External link IDs of deferred links, appended in cavity order.
     * @returns {void}
     */
    static createCavityTriangle(replayState, positions, boundaryInfo, pointIndex, deferredEdges, externalEdgeIds) {
        const boundaryLink = replayState.links.get(Math.abs(boundaryInfo))
        if (!boundaryLink) {
            return
        }

        const firstIndex = boundaryInfo > 0 ? boundaryLink.firstNode : boundaryLink.lastNode
        const secondIndex = boundaryInfo > 0 ? boundaryLink.lastNode : boundaryLink.firstNode
        const side = ReplayTriangles.classifyCavityEdge(positions, firstIndex, secondIndex, pointIndex)
        if (side === 0) {
            return
        }

        const firstLinkInfo = ReplayTriangles.ensureLink(replayState, pointIndex, firstIndex, false)
        const lastLinkInfo = ReplayTriangles.ensureLink(replayState, secondIndex, pointIndex, false)
        if (side > 0) {
            ReplayTriangles.addTriangleFromNodeValues(
                replayState,
                Math.abs(firstLinkInfo),
                firstLinkInfo > 0,
                Math.abs(boundaryInfo),
                boundaryInfo > 0,
                Math.abs(lastLinkInfo),
                lastLinkInfo > 0,
                firstIndex,
                pointIndex,
                secondIndex
            )
            return
        }

        const externalEdgeId = ReplayTriangles.deferredExternalLinkId(
            positions,
            firstIndex,
            secondIndex,
            pointIndex,
            firstLinkInfo,
            lastLinkInfo
        )
        deferredEdges.push(boundaryInfo)
        if (externalEdgeId > 0) {
            externalEdgeIds.push(externalEdgeId)
        }
    }

    /**
     * Allocates one element ID, stores its signed links and attaches it to those links, before circle binding.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number} firstEdgeId First edge ID.
     * @param {boolean} firstOrientation First edge orientation.
     * @param {number} secondEdgeId Second edge ID.
     * @param {boolean} secondOrientation Second edge orientation.
     * @param {number} thirdEdgeId Third edge ID.
     * @param {boolean} thirdOrientation Third edge orientation.
     * @param {number|null} requestedTriangleId Requested free positive ID, or null for the next element ID.
     * @returns {number} Allocated replay triangle ID.
     * @throws {MeshingFailure} When a link already has two incident elements.
     */
    static #appendTriangle(
        replayState,
        firstEdgeId,
        firstOrientation,
        secondEdgeId,
        secondOrientation,
        thirdEdgeId,
        thirdOrientation,
        requestedTriangleId
    ) {
        const triangleId =
            Number.isInteger(requestedTriangleId) && requestedTriangleId > 0 && !replayState.triangles.has(requestedTriangleId)
                ? requestedTriangleId
                : replayState.nextTriangleId
        replayState.nextTriangleId = Math.max(replayState.nextTriangleId, triangleId + 1)
        if (replayState.triangles instanceof ElementDomain) {
            replayState.triangles.append(
                triangleId,
                firstOrientation ? firstEdgeId : -firstEdgeId,
                secondOrientation ? secondEdgeId : -secondEdgeId,
                thirdOrientation ? thirdEdgeId : -thirdEdgeId
            )
        } else {
            replayState.triangles.set(triangleId, {
                id: triangleId,
                edgeIds: [firstEdgeId, secondEdgeId, thirdEdgeId],
                edgeOrientations: [firstOrientation, secondOrientation, thirdOrientation]
            })
        }
        ReplayTriangles.#attachReplayStateTriangleToLink(replayState, firstEdgeId, triangleId)
        ReplayTriangles.#attachReplayStateTriangleToLink(replayState, secondEdgeId, triangleId)
        ReplayTriangles.#attachReplayStateTriangleToLink(replayState, thirdEdgeId, triangleId)
        return triangleId
    }

    /**
     * Adds one replay-state triangle from signed edge infos.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number[]} edgeIds Triangle edge ids.
     * @param {boolean[]} edgeOrientations Triangle edge orientations.
     * @param {number|null} [requestedTriangleId=null] Optional ordered element id to preserve.
     * @param {number[]|null} [circleNodes=null] Optional addTriangle node order for circle binding.
     * @returns {number} Replay-state triangle id.
     * @internal
     */
    static addTriangleFromEdgeInfos(replayState, edgeIds, edgeOrientations, requestedTriangleId = null, circleNodes = null) {
        return ReplayTriangles.addTriangleFromEdgeValues(
            replayState,
            edgeIds[0],
            edgeOrientations[0],
            edgeIds[1],
            edgeOrientations[1],
            edgeIds[2],
            edgeOrientations[2],
            requestedTriangleId,
            circleNodes
        )
    }

    /**
     * Attaches one triangle ID to one live replay link without duplicate incidence.
     *
     * @param {object} replayState Current replay mesh state.
     * @param {number} edgeId Live replay link ID.
     * @param {number} triangleId Replay triangle ID.
     * @returns {void}
     */
    static #attachReplayStateTriangleToLink(replayState, edgeId, triangleId) {
        const link = replayState.links.get(edgeId)
        if (!link) {
            LiveReplayCleanup.invalidateCleanup(replayState)
        }
        if (link && !link.triangleIds.includes(triangleId)) {
            // Adjacent triangle registration raises when a link already has two elements.
            // Mesh generation catches that failure and leaves the face unmeshed.
            if (link.triangleIds.length >= 2) {
                throw new MeshingFailure('Mesh link has more than two incident triangles')
            }
            link.triangleIds.push(triangleId)
        }
    }
}

/**
 * Inserts nodes into a mesh that only its Delaunay builder can reach.
 *
 * The insertion and retriangulation steps follow the same order that
 * `ReplayCavity.collectCavityLoopEdges` and `ReplayCavity.rebuildCavityTriangulation` perform for every other
 * graph. A private mesh has indexed links, signed element triplets and unpublished endpoint chains, so this
 * class resolves those storages once per insertion instead of once per link. It also finds the links of the
 * inserted node through a table indexed by their outer node: every outer node of a cavity is used by two new
 * triangles, and no other link can join it to the inserted node.
 */
export class DirectInsertion {
    // Link from the inserted node to each outer node as a signed link info, valid while the node's stamp
    // equals the current insertion number.
    static #spokes = new Int32Array(64)
    static #stamps = new Int32Array(64)
    static #insertion = 0

    /**
     * Reports whether a mesh is still private to its builder in all of its storages.
     * @param {ReplayMesh} state Replay mesh about to receive a node.
     * @returns {boolean} Whether `insert` may be used.
     */
    static accepts(state) {
        return (
            state.links instanceof IndexedLinkMap &&
            state.nodeLinks instanceof NodeLinkIncidence &&
            state.triangles instanceof ElementDomain &&
            !state.triangles.published &&
            Array.isArray(state.deletedLinkIds) &&
            typeof state.computedCircleSelection?.deleteTriangle === 'function' &&
            typeof state.computedCircleSelection.bindNodeValues === 'function' &&
            ReplayLinkIndex.isOwned(state)
        )
    }

    /**
     * Builds Delaunay triangulation's initial star with the same workspace as later insertions.
     * The auxiliary links are freshly allocated and distinct, so each toggle inserts a new key.
     * @param {ReplayMesh} state Unpublished mesh accepted by accepts, with the three auxiliary links.
     * @param {number[][]} positions Meshing coordinates including auxiliary vertices.
     * @param {number} pointIndex First node of the sorted frontier.
     * @param {number[]} superInfos Signed links of the super triangle in allocation order.
     * @returns {DeferredCavityEdges|null} Links requiring a polygon repair, or null for a full star.
     * @throws {MeshingFailure} When a link would receive a third element.
     */
    static seed(state, positions, pointIndex, superInfos) {
        const edges = CavityEdges.acquire(state)
        try {
            for (const info of superInfos) {
                edges.toggle(Math.abs(info), info > 0)
            }
            const infos = edges.computedInfos() ?? edges.computedEntries().map(([id, positive]) => (positive ? id : -id))
            return DirectInsertion.#createStar(state, positions, pointIndex, infos)
        } finally {
            edges.release()
        }
    }

    /**
     * Replaces the connected shot-circle cavity around a node by triangles joining the node to its boundary.
     * @param {ReplayMesh} state Private mesh accepted by `accepts`; its links, elements and circles are updated.
     * @param {number[][]} positions Geometry-space UV of every node.
     * @param {number} pointIndex Inserted node.
     * @param {number} seedTriangleId Live element containing the node.
     * @param {number[]} candidateTriangleIds Distinct live elements whose circles contain the node, in the solver
     * selection order. The list is consumed.
     * @returns {DeferredCavityEdges|null} Cavity links that need the left-polygon remesh, or null for a complete star.
     * @throws {MeshingFailure} When a link would receive a third element.
     */
    static insert(state, positions, pointIndex, seedTriangleId, candidateTriangleIds) {
        const tracked = LiveReplayCleanup.isTracking(state)
        const boundaryInfos = DirectInsertion.#removeCavity(state, seedTriangleId, candidateTriangleIds)
        const deferred = DirectInsertion.#createStar(state, positions, pointIndex, boundaryInfos)
        if (tracked) {
            DirectInsertion.#reportEmptyLinks(state, pointIndex, boundaryInfos)
        }
        return deferred
    }

    /**
     * Deletes the seed and every candidate connected to it through the current cavity boundary.
     * @param {ReplayMesh} state Private mesh.
     * @param {number} seedTriangleId First deleted element.
     * @param {number[]} candidates Candidate elements in selection order; deleted entries are zeroed.
     * @returns {number[]} Signed infos of the surviving cavity links in hash map order.
     */
    static #removeCavity(state, seedTriangleId, candidates) {
        const edges = CavityEdges.acquire(state)
        try {
            DirectInsertion.#deleteElement(state, seedTriangleId, edges)
            const count = candidates.length
            let firstLive = 0
            let index = 0
            while (index < count) {
                const triangleId = candidates[index]
                if (triangleId === seedTriangleId) {
                    candidates[index] = 0
                } else if (triangleId !== 0 && DirectInsertion.#touchesBoundary(state.triangles, triangleId, edges)) {
                    DirectInsertion.#deleteElement(state, triangleId, edges)
                    candidates[index] = 0
                    // Delaunay node insertion rescans the shot-circle list from its start after every
                    // deletion. Only the already deleted prefix is skipped.
                    while (firstLive < count && candidates[firstLive] === 0) {
                        firstLive++
                    }
                    index = firstLive
                    continue
                }
                index++
            }
            // A cavity that outgrew the direct slots still holds physical link IDs and orientations only.
            return edges.computedInfos() ?? edges.computedEntries().map(([id, isPositive]) => (isPositive ? id : -id))
        } finally {
            edges.release()
        }
    }

    /**
     * Reports whether a live element shares a link with the current cavity boundary.
     * @param {ElementDomain} domain Elements of the private mesh.
     * @param {number} triangleId Candidate element.
     * @param {CavityEdges} edges Current cavity boundary.
     * @returns {boolean} Whether one of the element's links is bound; false for an element that is not live.
     */
    static #touchesBoundary(domain, triangleId, edges) {
        const page = domain.page(triangleId)
        if (page === null) {
            return domain.get(triangleId)?.edgeIds.some((edgeId) => edges.has(edgeId)) === true
        }
        const offset = (triangleId & 63) * 3
        return edges.hasInfo(page[offset]) || edges.hasInfo(page[offset + 1]) || edges.hasInfo(page[offset + 2])
    }

    /**
     * Removes a triangle, toggling its links in the cavity boundary.
     * @param {ReplayMesh} state Private mesh.
     * @param {number} triangleId Live element.
     * @param {CavityEdges} edges Cavity boundary.
     * @returns {void}
     */
    static #deleteElement(state, triangleId, edges) {
        const domain = state.triangles
        const page = domain.page(triangleId)
        if (page === null) {
            // The element has been handed out as a record.
            ReplayLinks.deleteTriangle(state, triangleId, edges)
            return
        }
        state.computedCircleSelection.deleteTriangle(triangleId)
        // The signed slots survive removal of the membership bit.
        domain.delete(triangleId)
        const offset = (triangleId & 63) * 3
        DirectInsertion.#detachLink(state, triangleId, page[offset], edges)
        DirectInsertion.#detachLink(state, triangleId, page[offset + 1], edges)
        DirectInsertion.#detachLink(state, triangleId, page[offset + 2], edges)
    }

    /**
     * Detaches one link from a deleted element and removes it once both of its sides lie in the cavity.
     * @param {ReplayMesh} state Private mesh.
     * @param {number} triangleId Deleted element.
     * @param {number} info Signed link of the element.
     * @param {CavityEdges} edges Cavity boundary.
     * @returns {void}
     */
    static #detachLink(state, triangleId, info, edges) {
        const links = state.links
        const linkId = info > 0 ? info : -info
        const link = links.get(linkId)
        const incident = link.triangleIds
        // Adjacent triangle removal slides the second slot over the first.
        if (incident.length === 2) {
            if (incident[0] === triangleId) {
                incident[0] = incident[1]
                incident.pop()
            } else if (incident[1] === triangleId) {
                incident.pop()
            }
        } else if (incident.length === 1 && incident[0] === triangleId) {
            incident.pop()
        }
        if (!edges.toggleInfo(info) || link.deleted || link.frontier || incident.length !== 0) {
            return
        }
        // A live link's ID cannot already be in the reuse queue.
        links.delete(linkId)
        state.nodeLinks.remove(link.firstNode, linkId, 0)
        if (link.firstNode !== link.lastNode) {
            state.nodeLinks.remove(link.lastNode, linkId, 1)
        }
        state.deletedLinkIds.push(linkId)
    }

    /**
     * Joins the inserted node to every cavity link, as triangle construction does.
     * @param {ReplayMesh} state Private mesh with the cavity removed.
     * @param {number[][]} positions Geometry-space UV of every node.
     * @param {number} pointIndex Inserted node.
     * @param {number[]} boundaryInfos Signed cavity links in traversal order.
     * @returns {DeferredCavityEdges|null} Links that the node does not see from their inner side, if any.
     */
    static #createStar(state, positions, pointIndex, boundaryInfos) {
        const links = state.links
        const domain = state.triangles
        const selection = state.computedCircleSelection
        const insertion = DirectInsertion.#beginStar(state, positions.length, pointIndex)
        const spokes = DirectInsertion.#spokes
        const stamps = DirectInsertion.#stamps
        let deferred = null
        for (const boundaryInfo of boundaryInfos) {
            const boundary = links.get(boundaryInfo > 0 ? boundaryInfo : -boundaryInfo)
            const firstNode = boundaryInfo > 0 ? boundary.firstNode : boundary.lastNode
            const lastNode = boundaryInfo > 0 ? boundary.lastNode : boundary.firstNode
            const side = ReplayTriangles.classifyCavityEdge(positions, firstNode, lastNode, pointIndex)
            if (side === 0) {
                continue
            }
            // A new link runs in the direction its first triangle uses it: from the inserted node to the
            // link's start, and from the link's end back to the inserted node.
            if (stamps[firstNode] !== insertion) {
                spokes[firstNode] = ReplayTriangles.addIndexedLink(state, pointIndex, firstNode)
                stamps[firstNode] = insertion
            }
            if (stamps[lastNode] !== insertion) {
                spokes[lastNode] = -ReplayTriangles.addIndexedLink(state, lastNode, pointIndex)
                stamps[lastNode] = insertion
            }
            const firstInfo = spokes[firstNode]
            const lastInfo = -spokes[lastNode]
            if (side < 0) {
                deferred ??= { edgeInfos: [], externalEdgeIds: [] }
                deferred.edgeInfos.push(boundaryInfo)
                deferred.externalEdgeIds.push(
                    ReplayTriangles.deferredExternalLinkId(positions, firstNode, lastNode, pointIndex, firstInfo, lastInfo)
                )
                continue
            }
            const triangleId = state.nextTriangleId
            state.nextTriangleId = triangleId + 1
            domain.append(triangleId, firstInfo, boundaryInfo, lastInfo)
            DirectInsertion.#attachElement(links.get(firstInfo > 0 ? firstInfo : -firstInfo), triangleId)
            DirectInsertion.#attachElement(boundary, triangleId)
            DirectInsertion.#attachElement(links.get(lastInfo > 0 ? lastInfo : -lastInfo), triangleId)
            if (selection.bindNodeValues(triangleId, firstNode, pointIndex, lastNode) === false) {
                // Triangle insertion allocates an element first, then triangle removal
                // detaches it if circumcircle registration fails. Its ID and links remain allocated.
                ReplayLinks.deleteTriangle(state, triangleId)
            }
        }
        return deferred
    }

    /**
     * Starts an empty spoke table and enters the links that the node already has, such as its frontier links.
     * @param {ReplayMesh} state Private mesh.
     * @param {number} nodeCount Number of nodes the table must address.
     * @param {number} pointIndex Inserted node.
     * @returns {number} Insertion number that marks valid table entries.
     */
    static #beginStar(state, nodeCount, pointIndex) {
        if (nodeCount > DirectInsertion.#stamps.length) {
            const capacity = Math.max(nodeCount, DirectInsertion.#stamps.length * 2)
            DirectInsertion.#stamps = new Int32Array(capacity)
            DirectInsertion.#spokes = new Int32Array(capacity)
            DirectInsertion.#insertion = 0
        } else if (DirectInsertion.#insertion === 0x7fffffff) {
            DirectInsertion.#stamps.fill(0)
            DirectInsertion.#insertion = 0
        }
        const insertion = ++DirectInsertion.#insertion
        for (const linkId of state.nodeLinks.linkIdsOf(pointIndex)) {
            const link = state.links.get(linkId)
            const isForward = link.firstNode === pointIndex
            const outerNode = isForward ? link.lastNode : link.firstNode
            DirectInsertion.#spokes[outerNode] = isForward ? linkId : -linkId
            DirectInsertion.#stamps[outerNode] = insertion
        }
        return insertion
    }

    /**
     * Attaches a new element to one of its links.
     * @param {ReplayLink} link Live link.
     * @param {number} triangleId New element, not yet attached to this link.
     * @returns {void}
     * @throws {MeshingFailure} When the link already has two elements.
     */
    static #attachElement(link, triangleId) {
        // Adjacent triangle registration raises when a link already has two elements.
        // Mesh generation catches that failure and leaves the face unmeshed.
        if (link.triangleIds.length >= 2) {
            throw new MeshingFailure('Mesh link has more than two incident triangles')
        }
        link.triangleIds.push(triangleId)
    }

    /**
     * Reports the links left without an element to the incremental cleanup.
     *
     * Only a cavity link whose triangle was not created, or a link of the inserted node, can have become or
     * stayed empty; links inside the cavity have been removed.
     * @param {ReplayMesh} state Private mesh after the star was created.
     * @param {number} pointIndex Inserted node.
     * @param {number[]} boundaryInfos Signed cavity links.
     * @returns {void}
     */
    static #reportEmptyLinks(state, pointIndex, boundaryInfos) {
        for (const info of boundaryInfos) {
            LiveReplayCleanup.recordReplayEmptyLink(state, state.links.get(Math.abs(info)))
        }
        for (const linkId of state.nodeLinks.linkIdsOf(pointIndex)) {
            LiveReplayCleanup.recordReplayEmptyLink(state, state.links.get(linkId))
        }
    }
}
