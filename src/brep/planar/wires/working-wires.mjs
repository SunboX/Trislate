import { PlanarWireReversal } from './wire-orientation-state.mjs'

/**
 * Builds an oriented traversal without publishing a rebuilt wire.
 * Topology repair retains the original occurrence storage when a repair makes no changes.
 * @param {object} face Source face and original STEP orientation.
 * @returns {object} Private forward working-wire view, or unchanged nonplanar face.
 */
export function buildPlanarWorkingWires(face) {
    if (face.surface?.type !== 'PLANE') {
        return face
    }
    return {
        ...face,
        pcurveTransferBounds: face.pcurveTransferBounds ?? face.bounds,
        bounds: face.bounds.map((bound) => ({
            ...bound,
            sameSense: true,
            localWireOrientation: 'forward',
            edges: PlanarWireReversal.resolveWireReversal(face, bound) ? bound.edges.toReversed().map(reverseEdge) : bound.edges
        }))
    }
}

/**
 * Composes one edge occurrence into the local forward wire.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
 * @returns {object} Value.
 */
function reverseEdge(edge) {
    return {
        ...edge,
        sameSense: !edge.sameSense,
        curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
        startVertexId: edge.endVertexId,
        endVertexId: edge.startVertexId,
        start: edge.end,
        end: edge.start,
        ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
        ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
    }
}
