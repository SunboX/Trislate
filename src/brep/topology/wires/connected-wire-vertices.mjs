import { PcurveWireOrder } from '../../../mesh/sampler/pcurves/wire-order.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'
import { transferParametricEdge } from '../../transfer/parametric-edge-transfer.mjs'

/**
 * Applies wire connectivity repair in descending junction order.
 * STEP representation reader uses max(read precision, maximum read precision), whose
 * default maximum is one working millimetre.
 * @param {object[]} faces Transferred shape faces sharing STEP vertex identities.
 * @param {object} options Working scale and read precision.
 * @returns {object[]} Faces with shared topology replacement-style vertex replacements.
 */
export function healConnectedWireVertices(faces, options = {}) {
    const scale = Number(options.lengthUnitScale) || 1
    const maximum = Math.max(1, (Number(options.modelPrecision) || 1e-7 / scale) * scale)
    const vertices = new Map()
    const replacements = new Map()
    let identity = -1
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                for (const [index, id] of [edge.startVertexId, edge.endVertexId].entries()) {
                    identity = Math.min(identity, id - 1)
                    const point = index === 0 ? edge.start : edge.end
                    const tolerance = Math.max(1e-7, (edge.vertexTolerances?.[index] ?? 0) * scale)
                    if (!vertices.has(id)) {
                        vertices.set(id, { id, point: point.map((value) => value * scale), tolerance })
                    } else {
                        vertices.get(id).tolerance = Math.max(vertices.get(id).tolerance, tolerance)
                    }
                }
            }
        }
    }
    /**
     * Resolves the current shared vertex after earlier junction replacements.
     * @param {unknown} id Identity used to look up or register this item.
     * @returns {unknown} Value produced by the current operation.
     */
    function vertex(id) {
        let value = vertices.get(id)
        while (replacements.has(value)) {
            value = replacements.get(value)
        }
        return value
    }
    for (const face of faces) {
        if (!['PLANE', 'CYLINDRICAL_SURFACE'].includes(face.surface?.type)) {
            continue
        }
        for (const bound of face.bounds ?? []) {
            const reverseBound = bound.sameSense === false
            let edges = reverseBound ? bound.edges.toReversed() : bound.edges
            if (
                bound.physicalWireReplacements &&
                edges.some((edge, index) => {
                    const previous = edges[(index + edges.length - 1) % edges.length]
                    return (reverseBound ? previous.startVertexId : previous.endVertexId) !== (reverseBound ? edge.endVertexId : edge.startVertexId)
                })
            ) {
                // Ordered wire data prepends edges of a reversed wire. Once a
                // Topology replacement child wire is flattened, that storage order can have
                // gaps even when the physical wire is connected. Wire reordering
                // precedes wire connectivity repair; retain the stored order for meshing.
                const starts = edges.map((edge) => vertex(reverseBound ? edge.endVertexId : edge.startVertexId).point)
                const ends = edges.map((edge) => vertex(reverseBound ? edge.startVertexId : edge.endVertexId).point)
                const order = PcurveWireOrder.resolveSpatialWireOrder(starts, ends)
                if (order.length === edges.length) {
                    edges = order.map((signed) => {
                        const edge = edges[Math.abs(signed) - 1]
                        return signed > 0 ? edge : { startVertexId: edge.endVertexId, endVertexId: edge.startVertexId }
                    })
                }
            }
            for (let index = edges.length - 1; index >= 0; index -= 1) {
                const current = edges[index],
                    previous = edges[(index + edges.length - 1) % edges.length]
                const first = vertex(reverseBound ? previous.startVertexId : previous.endVertexId)
                const second = vertex(reverseBound ? current.endVertexId : current.startVertexId)
                if (first === second) {
                    continue
                }
                const gap = distance(first.point, second.point)
                if (gap > maximum) {
                    continue
                }
                let combined
                if (gap <= 2.2250738585072014e-308) {
                    combined = vertex(current.startVertexId) === vertex(current.endVertexId) ? second : first
                } else {
                    const sphere = combineOrderedVertices(first, second, gap)
                    combined = { id: identity--, ...sphere }
                }
                if (first !== combined) {
                    replacements.set(first, combined)
                }
                if (second !== combined) {
                    replacements.set(second, combined)
                }
            }
        }
    }
    if (!replacements.size) {
        return faces
    }
    for (const face of faces) {
        for (const bound of face.bounds ?? []) {
            for (const edge of bound.edges ?? []) {
                const first = vertex(edge.startVertexId),
                    last = vertex(edge.endVertexId)
                if (first === vertices.get(edge.startVertexId) && last === vertices.get(edge.endVertexId)) {
                    continue
                }
                // Edge copy with replacement vertices retains the existing curve interval.
                const transfer = transferParametricEdge(edge, options)
                edge.transferredParameterRange = transfer.range.map((value) => (transfer.curve?.type === 'line' ? value / scale : value))
                edge.workingParameterRange = transfer.range.slice()
                edge.workingParameterScale = scale
                edge.startVertexId = first.id
                edge.endVertexId = last.id
                edge.start = first.point.map((value) => value / scale)
                edge.end = last.point.map((value) => value / scale)
                edge.vertexTolerances = [first.tolerance / scale, last.tolerance / scale]
                WorkingPoint.retainEdgeVertices(edge, [first.point, last.point], scale)
            }
        }
    }
    return faces
}

/**
 * Applies vertex merging's enclosing spheres and 1.0001 guard.
 * @param {{ point: number[], tolerance: number }} first First sequence with `tolerance`, `point`.
 * @param {object} second Second operand with `tolerance`, `point`.
 * @param {number} gap Gap used by the operation.
 * @returns {{ point: unknown, tolerance: number }} Value.
 */
export function combineOrderedVertices(first, second, gap) {
    let point, tolerance
    if (gap + second.tolerance <= first.tolerance) {
        point = first.point.slice()
        tolerance = first.tolerance
    } else if (gap + first.tolerance <= second.tolerance) {
        point = second.point.slice()
        tolerance = second.tolerance
    } else {
        tolerance = 0.5 * (gap + first.tolerance + second.tolerance)
        const shift = gap > 0 ? (second.tolerance - first.tolerance) / gap : 0
        point = first.point.map((value, axis) => 0.5 * ((1 - shift) * value + (1 + shift) * second.point[axis]))
    }
    return { point, tolerance: tolerance * 1.0001 }
}

/**
 * Computes 3D distance in component order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, second) {
    const delta = first.map((value, axis) => value - second[axis])
    return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
}
