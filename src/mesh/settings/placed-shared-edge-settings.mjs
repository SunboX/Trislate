import { EdgePointOverrides } from '../sampler/sampling/overrides/point.mjs'

/**
 * Initializes shared geometry's edge polygons from its first placed meshing owner.
 *
 * Assembly meshes the free shape before enumerating its occurrences. The retained edge polygons
 * belong to the shared topology, so later occurrences reuse the first owner's discretization.
 * Preparing this map before mesh-job dispatch makes that owner independent of worker order.
 *
 * @param {object} topology Shared geometry topology with body groups.
 * @param {object} settings Free-shape meshing settings and shared edge-owner maps.
 * @param {number[][]} matrix First owner's placement in document coordinates.
 * @param {number[][]|undefined} workingMatrix First owner's working placement.
 * @param {WeakMap<object, Map<number, object>>} prepared Maps prepared in owner order.
 * @returns {Map<number, object>} Geometry-local edge polygons shared by every occurrence.
 */
export function resolveFirstPlacedSharedEdgePointOverrides(topology, settings, matrix, workingMatrix, prepared) {
    // No retained shared polygon exists to initialize; preserve the sampler cache identity.
    if (!settings.edgePointOverrides?.size) {
        return settings.edgePointOverrides
    }

    const existing = prepared.get(topology)
    if (existing) {
        return existing
    }

    if (isUnchangedPlacement(matrix, workingMatrix)) {
        prepared.set(topology, settings.edgePointOverrides)
        return settings.edgePointOverrides
    }

    const placedSettings = {
        ...settings,
        supportTransform: matrix,
        workingSurfaceTransform: workingMatrix,
        // Rebuild from the source curves rather than feeding the unplaced donor map back in.
        edgePointOverrides: undefined
    }
    const overrides = new Map()
    for (const group of topology.groups ?? []) {
        for (const [edgeId, polygon] of EdgePointOverrides.build(group.faces, placedSettings)) {
            overrides.set(edgeId, polygon)
        }
    }
    prepared.set(topology, overrides)
    return overrides
}

/**
 * Selects the faces whose unplaced polygons `resolveFirstPlacedSharedEdgePointOverrides` leaves in use.
 *
 * Topologies whose first owner moves them rebuild every polygon from the source curves. Only topologies
 * with an unchanged first placement read the unplaced ones. Polygons belong to topological edges, so each
 * face that owns an edge of such a topology stays a possible donor, in the original face order.
 *
 * @param {object} scope Free-shape scope with faces, topologies and placements by semantic node identity.
 * @returns {object[]} All faces of the scope when a node reads the unplaced polygons directly, otherwise the required ones.
 */
export function unplacedEdgePolygonFaces(scope) {
    const owners = new Set()
    const edgeIds = new Set()
    for (const nodeId of scope.nodeIds) {
        const matrix = scope.surfaceTransformsByNodeId.get(nodeId)
        const topology = scope.topologiesByNodeId?.get(nodeId)
        if (!topology || !matrix) {
            return scope.faces
        }
        if (!owners.has(topology)) {
            owners.add(topology)
            if (isUnchangedPlacement(matrix, scope.workingSurfaceTransformsByNodeId.get(nodeId))) {
                collectEdgeIds(topology, edgeIds)
            }
        }
    }
    return scope.faces.filter((face) => (face.bounds ?? []).some((bound) => (bound.edges ?? []).some((edge) => edgeIds.has(edge.id))))
}

/**
 * Adds the identities of all edges that bound a topology's faces.
 * @param {object} topology Shared geometry topology with body groups.
 * @param {Set<number>} edgeIds Receives the edge identities.
 * @returns {void}
 */
function collectEdgeIds(topology, edgeIds) {
    for (const group of topology.groups ?? []) {
        for (const face of group.faces) {
            for (const bound of face.bounds ?? []) {
                for (const edge of bound.edges ?? []) {
                    edgeIds.add(edge.id)
                }
            }
        }
    }
}

/**
 * Detects a first owner whose document and working locations both leave the free shape in place.
 * @param {number[][]} matrix Placement in document coordinates.
 * @param {number[][]|undefined} workingMatrix Working placement.
 * @returns {boolean} Whether the unplaced polygons already belong to this owner.
 */
function isUnchangedPlacement(matrix, workingMatrix) {
    return isExactlyIdentityMatrix(matrix) && (!workingMatrix || isExactlyIdentityMatrix(workingMatrix))
}

/**
 * Detects an unchanged placement without discarding small matrix residuals.
 * @param {number[][]} matrix Affine placement.
 * @returns {boolean} Whether all matrix entries equal the identity exactly.
 * @private
 */
function isExactlyIdentityMatrix(matrix) {
    return (
        Array.isArray(matrix) &&
        matrix.length === 4 &&
        matrix.every((row, rowIndex) => row.length === 4 && row.every((value, columnIndex) => value === (rowIndex === columnIndex ? 1 : 0)))
    )
}
