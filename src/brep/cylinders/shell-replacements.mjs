import { WorkingPoint } from '../../mesh/sampler/geometry/working-point.mjs'
import { applySharedReplacements } from '../placement/shared-edge-replacements.mjs'
import { materializeCylinderEdge, materializeCylinderRoots } from './physical-edges.mjs'

/**
 * Applies the topology replacement history from the cylindrical faces to all owners in this shell.
 * Forward child order belongs to the physical edge, while each support keeps its own 2D curve.
 * @param {object[]} sourceFaces Face identities before wire repair.
 * @param {object[]} repaired Corresponding faces after tolerance and pcurve repair.
 * @param {Map<object,object>} plans Per-source-face shell assembly results.
 * @param {number} scale Working units per document length unit.
 * @returns {object[]} Final faces in shell traversal order.
 */
export function publishCylindricalShellReplacements(sourceFaces, repaired, plans, scale) {
    const edgeReplacements = new Map()
    const vertexReplacements = new Map()
    for (const plan of plans.values()) {
        for (const [id, vertex] of plan.vertexReplacements) {
            vertexReplacements.set(id, vertex)
        }
        for (const [id, record] of plan.notchReplacements) {
            edgeReplacements.set(id, record)
        }
        for (const [id, children] of plan.splitReplacements) {
            const pieces = children.map((chain) =>
                materializeCylinderEdge({ ...chain, reversed: false }, plan.surface, plan.settings)
            )
            edgeReplacements.set(id, { physicalWire: true, forward: true, pieces })
        }
    }
    return repaired.flatMap((face, index) => {
        const plan = plans.get(sourceFaces[index])
        if (plan) {
            return materializeCylinderRoots(face, plan.surface, plan.settings, plan.groups, plan.roots, plan.surfaceBounds)
        }
        const replacement = applySharedReplacements(face, edgeReplacements)
        if (!vertexReplacements.size) {
            return [replacement]
        }
        return [
            {
                ...replacement,
                bounds: replacement.bounds.map((bound) => ({
                    ...bound,
                    edges: bound.edges.map((edge) => applyPhysicalVertices(edge, vertexReplacements, scale))
                }))
            }
        ]
    })
}

/**
 * Carries both the shared shape identity and its original working coordinates through worker serialization.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `start`, `end`, `startVertexId`.
 * @param {Map<unknown, unknown>} replacements Replacements used by the operation.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {unknown} Value produced by the current operation.
 */
function applyPhysicalVertices(edge, replacements, scale) {
    const start = replacements.get(edge.startVertexId)
    const end = replacements.get(edge.endVertexId)
    if (!start && !end) {
        return edge
    }
    const result = {
        ...edge,
        start: start?.position ?? edge.start,
        end: end?.position ?? edge.end,
        startVertexId: start?.id ?? edge.startVertexId,
        endVertexId: end?.id ?? edge.endVertexId,
        vertexTolerances: [
            start ? start.tolerance / scale : edge.vertexTolerances[0],
            end ? end.tolerance / scale : edge.vertexTolerances[1]
        ]
    }
    return WorkingPoint.retainEdgeVertices(
        result,
        [
            start?.point ?? WorkingPoint.read(edge.start, scale) ?? edge.start.map((value) => value * scale),
            end?.point ?? WorkingPoint.read(edge.end, scale) ?? edge.end.map((value) => value * scale)
        ],
        scale
    )
}
