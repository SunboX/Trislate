import { PackedMap } from './packed-map.mjs'

/**
 * Applies internal edge insertion before frontier adjustment.
 *
 * The solver snapshots the fixed-link IDs in a new packed map, determines which
 * sides lack a triangle, and repairs those sides in stored-direction order.
 * @param {number[][]} geometryPositions Meshing coordinates.
 * @param {object} replayState Current replay mesh.
 * @param {Set<string>} constrainedEdges Constrained edge keys.
 * @param {function(number[][], object, Set<string>, number[]): boolean} meshLeftPolygon Rebuilds one side of a link.
 * @returns {void}
 */
export function insertReplayStateInternalEdges(geometryPositions, replayState, constrainedEdges, meshLeftPolygon) {
    const internalEdges = PackedMap.selectKeys(replayState.links, (link) => link.fixed)
    for (const id of internalEdges) {
        const link = replayState.links.get(id)
        if (!link) {
            continue
        }
        const missing = [true, true]
        for (const triangleId of link.triangleIds) {
            const triangle = replayState.triangles.get(triangleId)
            const index = triangle?.edgeIds.indexOf(id) ?? -1
            if (index >= 0) {
                missing[triangle.edgeOrientations[index] ? 0 : 1] = false
            }
        }
        if (missing[0]) {
            meshLeftPolygon(geometryPositions, replayState, constrainedEdges, [link.firstNode, link.lastNode])
        }
        if (missing[1]) {
            meshLeftPolygon(geometryPositions, replayState, constrainedEdges, [link.lastNode, link.firstNode])
        }
    }
}
