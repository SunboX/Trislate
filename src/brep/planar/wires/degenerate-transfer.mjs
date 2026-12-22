import { AnalyticGeometry } from '../../surfaces/analytic/core.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'

const LINEAR_COINCIDENCE_TOLERANCE = 1e-7

/**
 * Retains STEP's confused vertices and removes collapsed planar curve edges.
 * STEP edge loop transfer binds coincident vertices before constructing its edges.
 * Edge construction marks a closed interval degenerate when its midpoint is also
 * within linear tolerance. Planar transfer removes supplied pcurves; topology repair removes
 * these degenerate edges without a pcurve before the mesh visitor sees the wire.
 * @param {object[]} faces Faces in transfer order sharing vertex/edge identities.
 * @param {object} [options={}] Working scale and projection precision.
 * @returns {object[]} Faces with transferred vertex identities and retained edges.
 */
export function transferPlanarDegenerateEdges(faces, options = {}) {
    const scale = options.lengthUnitScale ?? 1
    const vertices = new Map()
    const aliases = new Map()
    const removed = new Set()
    const retainedRanges = new Map()
    const translatedEdges = new Set()
    /**
     * Resolves the vertex currently bound by topology transfer context.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {unknown} Value produced by the current operation.
     */
    function canonical(id) {
        while (aliases.has(id)) {
            id = aliases.get(id)
        }
        return id
    }
    for (const face of faces) {
        if (AnalyticGeometry.describeSurface(face.surface?.entity)?.type !== 'plane') {
            continue
        }
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                // Polygon loop transfer has its own point/edge construction path.
                if (!edge.curve || ![edge.startVertexId, edge.endVertexId].every(Number.isFinite)) {
                    continue
                }
                const ids =
                    edge.curveMatchesEdgeOrientation === false
                        ? [edge.endVertexId, edge.startVertexId]
                        : [edge.startVertexId, edge.endVertexId]
                const points = edge.curveMatchesEdgeOrientation === false ? [edge.end, edge.start] : [edge.start, edge.end]
                const firstBound = vertices.has(ids[0])
                const lastBound = vertices.has(ids[1])
                ids.forEach((id, index) => {
                    if (!vertices.has(id)) {
                        vertices.set(id, points[index])
                    }
                })
                const first = canonical(ids[0])
                const last = canonical(ids[1])
                if (workingDistance(vertices.get(first), vertices.get(last), scale) > LINEAR_COINCIDENCE_TOLERANCE) {
                    continue
                }
                if (first !== last) {
                    // STEP edge loop transfer keeps an already translated endpoint when
                    // only one was bound; with both bound it rebinds Vend to Vstart.
                    if (!lastBound || firstBound) {
                        aliases.set(last, first)
                    } else {
                        aliases.set(first, last)
                    }
                }
                const transfer = transferParametricEdge(edge, options)
                if (!transfer.curve) {
                    continue
                }
                const [lower, upper] = transfer.range
                const firstPoint = transfer.value3d(lower)
                const lastPoint = transfer.value3d(upper)
                const midpoint = transfer.value3d((lower + upper) / 2)
                if (
                    workingDistance(firstPoint, lastPoint) <= LINEAR_COINCIDENCE_TOLERANCE &&
                    workingDistance(firstPoint, midpoint) < LINEAR_COINCIDENCE_TOLERANCE
                ) {
                    removed.add(edge.id)
                } else if (ids[0] !== ids[1]) {
                    // Edge construction from a 3D curve uses the original STEP Cartesian points
                    // when the translated vertices are the same. Keep that range
                    // independently of the canonical topology point.
                    const dimensional = ['line', 'parabola'].includes(AnalyticGeometry.describeCurve(edge.curve)?.type)
                    retainedRanges.set(
                        edge.id,
                        transfer.range.map((value) => (dimensional ? value / scale : value))
                    )
                }
            }
            // STEP edge loop transfer's second pass joins confused adjacent vertices
            // before any edge of this wire is constructed. Unlike wire connectivity repair,
            // this rebinds to an existing endpoint without averaging its position.
            for (let index = 0; index < bound.edges.length; index += 1) {
                const previous = bound.edges[index]
                const next = bound.edges[(index + 1) % bound.edges.length]
                if ([previous.startVertexId, previous.endVertexId].some((id) => [next.startVertexId, next.endVertexId].includes(id))) {
                    continue
                }
                const first = canonical(previous.endVertexId),
                    last = canonical(next.startVertexId)
                if (first === last) {
                    continue
                }
                if (!vertices.has(first) || !vertices.has(last)) {
                    continue
                }
                if (
                    workingDistance(vertices.get(first), vertices.get(last), scale) >
                    Math.max(LINEAR_COINCIDENCE_TOLERANCE, (options.modelPrecision ?? 0) * scale)
                ) {
                    continue
                }
                if (!translatedEdges.has(previous.id)) {
                    aliases.set(first, last)
                } else if (!translatedEdges.has(next.id)) {
                    aliases.set(last, first)
                }
            }
            for (const edge of bound.edges) {
                translatedEdges.add(edge.id)
            }
        }
    }
    if (!aliases.size && !removed.size) {
        return faces
    }
    return faces.map((face) => ({
        ...face,
        bounds: face.bounds.map((bound) => ({
            ...bound,
            ...(AnalyticGeometry.describeSurface(face.surface?.entity)?.type === 'cone' && bound.edges.length === 1 && removed.has(bound.edges[0].id)
                ? { loopType: 'vertex', vertex: bound.edges[0].start, vertexId: bound.edges[0].startVertexId }
                : {}),
            edges: bound.edges
                .filter((edge) => !removed.has(edge.id))
                .map((edge) => {
                    const startVertexId = canonical(edge.startVertexId)
                    const endVertexId = canonical(edge.endVertexId)
                    const range = retainedRanges.get(edge.id)
                    if (startVertexId === edge.startVertexId && endVertexId === edge.endVertexId && !range) {
                        return edge
                    }
                    return {
                        ...edge,
                        startVertexId,
                        endVertexId,
                        start: vertices.get(startVertexId) ?? edge.start,
                        end: vertices.get(endVertexId) ?? edge.end,
                        ...(range ? { transferredParameterRange: range } : {})
                    }
                })
        }))
    }))
}

/**
 * Computes 3D distance after the actual coordinate transfer, before subtraction.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} last Last sequence in the calculation.
 * @param {number} [scale=1] Multiplier between the source and working coordinate spaces.
 * @returns {number} Value.
 */
function workingDistance(first, last, scale = 1) {
    const delta = first.map((value, axis) => value * scale - last[axis] * scale)
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}
