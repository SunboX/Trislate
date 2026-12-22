import { NodeLinkIncidence } from './node-incidence.mjs'
import { ElementDomain } from './element-domain.mjs'
import { BoundaryConstraintEdges } from './boundary-constraint-edges.mjs'
import { LiveReplayCleanup } from './live-replay-cleanup.mjs'
import { ReplayLinkIndex } from './replay-state-link-index.mjs'
import { ReplayLinks } from './link-replay.mjs'
import { IndexedLinkMap } from './indexed-link-map.mjs'
import { PackedMap } from './packed-map.mjs'
import { MeshingFailure } from '../../triangulation/mesh-failure.mjs'

/** @import { ReplayMesh } from './types.mjs' */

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
