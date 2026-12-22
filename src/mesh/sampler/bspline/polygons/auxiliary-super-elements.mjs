import { ReplayLinks } from './link-replay.mjs'

/** Removes meshing's auxiliary super-triangle elements from a replay element domain. */
export class AuxiliarySuperElements {
    /**
     * Removes auxiliary elements from an element domain without publishing it as a packed map.
     *
     * The walk follows `forEachRebuiltId`, the order of a `PackedMap` freshly built from the
     * domain's Map order, which is what `orderEntriesByPackedMap` applies for a domain.
     * The ID and record snapshot is taken before any deletion, as `orderEntriesByPackedMap` does. Elements
     * still stored as signed links recover the triangle nodes from their first and last link without
     * materializing a mutable triangle record.
     *
     * @param {import('./types.mjs').ReplayMesh} replayState Current replay mesh state.
     * @param {import('./element-domain.mjs').ElementDomain} domain The state's element domain, private or published.
     * @param {number} firstSuperIndex First super-triangle node index.
     * @param {import('./integer-data-map.mjs').IntegerDataMap} loopEdges Loop-edge toggle map passed to every deletion.
     * @returns {void}
     */
    static removeFromPrivateDomain(replayState, domain, firstSuperIndex, loopEdges) {
        const removedIds = []
        domain.forEachRebuiltId((triangleId, page, offset) => {
            const links = replayState.links
            let firstInfo
            let lastInfo
            if (page) {
                firstInfo = page[offset]
                lastInfo = page[offset + 2]
            } else {
                const triangle = domain.get(triangleId)
                firstInfo = triangle.edgeOrientations[0] ? triangle.edgeIds[0] : -triangle.edgeIds[0]
                lastInfo = triangle.edgeOrientations[2] ? triangle.edgeIds[2] : -triangle.edgeIds[2]
            }
            const firstLink = links.get(Math.abs(firstInfo))
            const lastLink = links.get(Math.abs(lastInfo))
            if (!firstLink || !lastLink) {
                return
            }
            // Triangle node lookup: both nodes of the first link, then the
            // start node of the oriented last link.
            const first = firstInfo > 0 ? firstLink.firstNode : firstLink.lastNode
            const second = firstInfo > 0 ? firstLink.lastNode : firstLink.firstNode
            const third = lastInfo > 0 ? lastLink.firstNode : lastLink.lastNode
            if (first >= firstSuperIndex || second >= firstSuperIndex || third >= firstSuperIndex) {
                removedIds.push(triangleId)
            }
        })
        for (const triangleId of removedIds) {
            ReplayLinks.deleteTriangle(replayState, triangleId, loopEdges)
        }
    }
}
