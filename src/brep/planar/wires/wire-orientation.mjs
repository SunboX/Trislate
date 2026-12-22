import { resolveFaceWireDisposition } from '../../topology/faces/face-wire-orientation.mjs'

/** Classifies and orients wire groups for planar faces. */
export class PlanarWireOrientation {
    /**
     * Classifies containment and material side to orient a face with multiple wires.
     * Each other wire is classified by its edge midpoints; disjoint wire boxes are
     * skipped. Both infinite-point classification and reverse containment matter.
     *
     * @param {object[]} bounds Graph bounds containing intermediate edge adaptors.
     * @param {boolean[]} [reversals] Face-relative reversals from this wire orientation correction call.
     * @returns {object[]} Oriented graph bounds in original wire order.
     */
    static orientWires(bounds, reversals = PlanarWireOrientation.resolveWireDisposition(bounds).reversed) {
        return bounds.map((bound, index) => (reversals[index] ? { ...bound, edges: bound.edges.toReversed().map(PlanarWireOrientation.#reverseEdge) } : bound))
    }

    /**
     * Classify the current working bounds once. Wire orientation correction
     * chooses their orientations and fills wire indexing for the later face partitioning.
     * @param {object[]} bounds Wire occurrences with curve adaptors.
     * @returns {{groups: number[][], reversed: boolean[]}} Face partitions and the orientation of each wire.
     */
    static resolveWireDisposition(bounds) {
        const wires = bounds.map((bound) =>
            bound.edges.map((edge) => ({
                ...edge.geometryTransfer,
                id: edge.id,
                startVertexId: edge.startVertexId,
                endVertexId: edge.endVertexId,
                reversed: edge.geometryTransfer?.reversed ?? !edge.curveMatchesEdgeOrientation
            }))
        )
        return resolveFaceWireDisposition(wires)
    }

    /**
     * Reverses the occurrence without changing its physical curve or vertex identities.
     * Tolerances belong to those vertices, so both endpoint snapshots follow the swap.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
     * @returns {object} Value.
     */
    static #reverseEdge(edge) {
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
}
