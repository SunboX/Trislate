import { CavityEdges } from './cavity-edge-workspace.mjs'
import { ElementDomain } from './element-domain.mjs'
import { LiveReplayCleanup } from './live-replay-cleanup.mjs'
import { IndexedLinkMap } from './indexed-link-map.mjs'
import { NodeLinkIncidence } from './node-incidence.mjs'
import { ReplayLinkIndex } from './replay-state-link-index.mjs'
import { ReplayLinks } from './link-replay.mjs'
import { ReplayTriangles } from './cavity-state.mjs'
import { MeshingFailure } from '../../triangulation/mesh-failure.mjs'

/** @import { DeferredCavityEdges, ReplayLink, ReplayMesh } from './types.mjs' */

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
