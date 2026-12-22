import { BoundaryConstraintEdges } from '../bspline/polygons/boundary-constraint-edges.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'

/**
 * Selects physical edges which have more than one pcurve occurrence on this face.
 * @param {object} face Transferred face or face occurrence being processed with `bounds`.
 * @returns {Set<unknown>|null} Face seam identities, or null when unavailable.
 */
export function collectFaceSeamIdentities(face) {
    const seen = new Set()
    const repeated = new Set()
    for (const bound of face.bounds) {
        for (const edge of bound.edges) {
            const identity = edge.physicalEdgeIdentity ?? edge.id ?? edge
            if (seen.has(identity)) {
                repeated.add(identity)
            } else {
                seen.add(identity)
            }
        }
    }
    return repeated.size ? repeated : null
}

/**
 * Seam edge orientation correction marks a pcurve INTERNAL if both of its actual
 * endpoints agree with either end of another pcurve on the same physical edge and face.
 * This test uses the mesh repair's working UVs before mesh-node tolerance registration.
 * @param {object[]} wires Wires in face traversal order.
 * @param {number} scale Multiplier between the source and working coordinate spaces.
 * @returns {Map<unknown, unknown>} Coincident seam links.
 */
export function collectCoincidentSeamLinks(wires, scale) {
    const groups = new Map()
    const fixed = new Map()
    for (const wire of wires) {
        for (const occurrence of wire.seamPcurves ?? []) {
            const group = groups.get(occurrence.identity) ?? []
            if (!group.length) {
                groups.set(occurrence.identity, group)
            }
            const endpoints = occurrence.endpoints.map((uv) => WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale])
            group.push({ wire, polygon: occurrence.polygon, endpoints })
        }
    }
    const coincidenceToleranceSquared = 1e-7 * 1e-7
    for (const group of groups.values()) {
        for (const current of group) {
            const coincident = group.some(
                (other) =>
                    other !== current &&
                    current.endpoints.every((point) =>
                        other.endpoints.some((endpoint) => PlanarGeometry.squaredDistance2D(point, endpoint) < coincidenceToleranceSquared)
                    )
            )
            if (!coincident) {
                continue
            }
            let keys = fixed.get(current.wire)
            if (!keys) {
                keys = new Set()
                fixed.set(current.wire, keys)
            }
            for (let index = 1; index < current.polygon.length; index++) {
                keys.add(BoundaryConstraintEdges.edgeKey(current.polygon[index - 1], current.polygon[index]))
            }
        }
    }
    return fixed
}
