import { ElementDomain } from './element-domain.mjs'
import { BoundaryConstraintEdges } from './boundary-constraint-edges.mjs'
import { ReplayLinkIndex } from './replay-state-link-index.mjs'
import { ReplayLinks } from './link-replay.mjs'
import { IndexedLinkMap } from './indexed-link-map.mjs'
import { PackedMap } from './packed-map.mjs'
import { NodeLinkIncidence } from './node-incidence.mjs'

/** Copies replay domains and rewrites a live replay graph onto a compacted node buffer. */
export class CompactedReplayRemap {
    /**
     * Clones a domain map while preserving allocation and bucket history.
     * @param {Map<number, object>} domain Mesh domain.
     * @param {(value: object) => object} copyValue Mesh-value copier.
     * @returns {PackedMap} Independent domain state.
     */
    static cloneDomain(domain, copyValue) {
        if (domain instanceof ElementDomain) {
            // Equal to a clone of the published domain, without publishing the private source.
            return domain.copyToPackedMap(copyValue)
        }
        const computedDomain = domain instanceof PackedMap ? domain : new PackedMap(domain ?? [])
        return computedDomain.clone(copyValue)
    }

    /**
     * Remaps replay-state node indices after compacting the public position buffer.
     *
     * @param {object} replayState Current replay state.
     * @param {{usedIndices: Uint8Array, remappedIndices: Uint32Array, isIdentity: boolean}} positionRemap Position compaction index.
     * @returns {object} Replay state with node references rewritten to compacted indices.
     */
    static apply(replayState, positionRemap) {
        const usedIndices = positionRemap.usedIndices
        const remappedIndices = positionRemap.remappedIndices
        if (replayState.auxiliaryVertexIndices) {
            const previousAuxiliaryIndices = [...replayState.auxiliaryVertexIndices]
            replayState.auxiliaryVertexIndices.clear()
            for (const index of previousAuxiliaryIndices) {
                if (index >= usedIndices.length) {
                    replayState.auxiliaryVertexIndices.add(positionRemap.retainedCount + index - usedIndices.length)
                } else if (usedIndices[index] === 1) {
                    replayState.auxiliaryVertexIndices.add(remappedIndices[index])
                }
            }
        }
        if (positionRemap.isIdentity) {
            return replayState
        }
        // A graph still owned by its builder has published no string endpoint keys, and its pair table is the
        // only endpoint lookup. Its links keep distinct endpoint pairs under the injective remap, so the rebuilt
        // pair table stays authoritative: every resolve, register and removal answers as the published lookup
        // would. Keep it unpublished instead of formatting a key for every link of every later batch.
        const owned = ReplayLinkIndex.isOwned(replayState)
        const remappedLinks = CompactedReplayRemap.cloneDomain(replayState.links, (link) => link)
        const remappedLinkIdsByKey = owned ? null : new Map()
        // A private graph keeps its unpublished incidence chains: they answer every read like the ordered
        // per-node arrays built below and append and remove without copying lists. Only a self-link, which
        // the ordered arrays would hold twice, keeps the array form.
        const remappedNodeLinks =
            owned && replayState.nodeLinks instanceof NodeLinkIncidence && !CompactedReplayRemap.#hasSelfLink(replayState.links)
                ? new NodeLinkIncidence()
                : new Map()
        for (const link of replayState.links.values()) {
            const firstNode = usedIndices[link.firstNode] === 1 ? remappedIndices[link.firstNode] : undefined
            const lastNode = usedIndices[link.lastNode] === 1 ? remappedIndices[link.lastNode] : undefined
            if (firstNode == null || lastNode == null) {
                remappedLinks.delete(link.id)
                if (Array.isArray(replayState.deletedLinkIds) && !replayState.deletedLinkIds.includes(link.id)) {
                    replayState.deletedLinkIds.push(link.id)
                }
                continue
            }

            const remappedLink = {
                ...link,
                firstNode,
                lastNode,
                triangleIds: link.triangleIds.slice()
            }
            if (remappedLinks instanceof IndexedLinkMap) {
                remappedLinks.substitute(link.id, remappedLink)
            } else {
                Map.prototype.set.call(remappedLinks, link.id, remappedLink)
            }
            remappedLinkIdsByKey?.set(BoundaryConstraintEdges.edgeKey(firstNode, lastNode), link.id)
            if (remappedNodeLinks instanceof NodeLinkIncidence) {
                remappedNodeLinks.append(firstNode, link.id, 0)
                remappedNodeLinks.append(lastNode, link.id, 1)
            } else {
                CompactedReplayRemap.#appendNodeLink(remappedNodeLinks, firstNode, link.id)
                CompactedReplayRemap.#appendNodeLink(remappedNodeLinks, lastNode, link.id)
            }
        }

        replayState.links = remappedLinks
        replayState.linkIdsByKey = remappedLinkIdsByKey ?? new Map()
        replayState.nodeLinks = remappedNodeLinks
        ReplayLinkIndex.rebuild(replayState, owned)
        for (const [triangleId, triangle] of [...replayState.triangles.entries()]) {
            if (!triangle.edgeIds.every((edgeId) => replayState.links.has(edgeId))) {
                // Triangle removal invalidates the stored circle before removing
                // the element. Later control batches still query this same lazy cell filter.
                ReplayLinks.deleteTriangle(replayState, triangleId)
            }
        }

        return replayState
    }

    /**
     * Reports whether any link starts and ends at the same node.
     * @param {Map<number, {firstNode: number, lastNode: number}>} links Live replay links by ID; they are only read.
     * @returns {boolean} Whether a self-link exists.
     * @private
     */
    static #hasSelfLink(links) {
        for (const link of links.values()) {
            if (link.firstNode === link.lastNode) {
                return true
            }
        }
        return false
    }

    /**
     * Appends one link id to a replay-state node adjacency map.
     *
     * @param {Map<number, number[]>} nodeLinks Node adjacency map.
     * @param {number} nodeIndex Node index.
     * @param {number} linkId Link id.
     * @returns {void}
     * @private
     */
    static #appendNodeLink(nodeLinks, nodeIndex, linkId) {
        if (!nodeLinks.has(nodeIndex)) {
            nodeLinks.set(nodeIndex, [])
        }
        nodeLinks.get(nodeIndex).push(linkId)
    }
}
