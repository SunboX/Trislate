import { PcurveWireOrder } from '../../../mesh/sampler/pcurves/wire-order.mjs'

/**
 * Applies wire reordering before generating missing face pcurves.
 * A disconnected STEP EDGE_LOOP is ordered using transferred vertex positions,
 * including closed edges and repeated seam occurrences. Connected wires keep
 * their original occurrences, preserving the identities used in owner caches.
 * @param {object[]} faces Transferred faces in document coordinates.
 * @param {{lengthUnitScale?: number}} settings Working units.
 * @returns {void}
 */
export function reorderFaceWires(faces, settings) {
    const scale = Number(settings.lengthUnitScale) || 1
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            const raw = bound.edges ?? []
            const begins = raw.map((edge) => edge.start.map((value) => value * scale))
            const ends = raw.map((edge) => edge.end.map((value) => value * scale))
            if (raw.every((unused, index) => squareDistance(ends[index], begins[(index + 1) % raw.length]) <= 1e-14)) {
                continue
            }
            // A reused polygon edge can traverse its first owner's vertices in either
            // direction. Check the order of the transferred local wire.
            const polyloop = raw.some((edge) => edge.sourceCurveType === 'POLY_LOOP')
            const reversed = polyloop && (face.sameSense === false) !== (bound.sameSense === false)
            const edges = reversed ? raw.toReversed().map(reverseOccurrence) : raw
            const order = reversed
                ? PcurveWireOrder.resolveSpatialWireOrder(ends.toReversed(), begins.toReversed())
                : PcurveWireOrder.resolveSpatialWireOrder(begins, ends)
            if (order.length !== edges.length) {
                continue
            }
            const ordered = order.map((index) => (index > 0 ? edges[index - 1] : reverseOccurrence(edges[-index - 1])))
            bound.edges = reversed ? ordered.toReversed().map(reverseOccurrence) : ordered
            if (polyloop) {
                bound.reorderedPolyloop = true
            }
        }
    }
}

/**
 * Returns squared 3D distance without changing its arithmetic order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function squareDistance(first, second) {
    const x = first[0] - second[0]
    const y = first[1] - second[1]
    const z = first[2] - second[2]
    return x * x + y * y + z * z
}

/**
 * Reverses one stored topological occurrence.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
 * @returns {object} Value.
 */
function reverseOccurrence(edge) {
    return {
        ...edge,
        sameSense: !edge.sameSense,
        curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
        start: edge.end,
        end: edge.start,
        startVertexId: edge.endVertexId,
        endVertexId: edge.startVertexId,
        ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
        ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
    }
}
