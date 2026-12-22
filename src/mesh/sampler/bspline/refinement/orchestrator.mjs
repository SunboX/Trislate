import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { StructuredBsplinePolygon } from '../polygons/sample.mjs'
export { refineConstrainedBsplinePolygonInteriorUvsByDeflection } from './refinement-control-loop.mjs'

/**
 * Removes replay triangles outside the classifier loop before deflection control starts.
 *
 * Wire replay can store mesh vertices in Delaunay insertion order while its constraint
 * edges describe a different loop order. The classifier boundary remains the authoritative face
 * domain; filtering against it removes stale external Watson triangles without re-triangulating
 * the accepted range nodes or changing their diagonal choices.
 *
 * @param {{positions: number[][], indices: number[], triangleOrders?: number[]}} triangulation Live pre-control triangulation.
 * @param {number[][]} domainBoundaryUvs Ordered classifier boundary UVs.
 * @param {number[][][]} domainInnerBoundaryUvs Inner classifier boundary loops.
 * @returns {object} Triangulation restricted to the classifier domain.
 * @private
 */
export function filterTriangulationTrianglesByDomainBoundary(triangulation, domainBoundaryUvs, domainInnerBoundaryUvs = []) {
    if (!triangulation || triangulation.indices.length === 0 || domainBoundaryUvs.length < 3) {
        return triangulation
    }

    const filteredIndices = []
    const filteredTriangleOrders = []
    for (let offset = 0, triangleIndex = 0; offset < triangulation.indices.length; offset += 3, triangleIndex += 1) {
        const triangle = triangulation.indices.slice(offset, offset + 3)
        const points = triangle.map((index) => triangulation.positions[index])
        if (points.some((point) => !Array.isArray(point))) {
            continue
        }

        const centroid = [(points[0][0] + points[1][0] + points[2][0]) / 3, (points[0][1] + points[1][1] + points[2][1]) / 3]
        const insideOuter = PlanarGeometry.pointInsidePolygon(centroid, domainBoundaryUvs) || StructuredBsplinePolygon.pointOnPolygonBoundary2D(centroid, domainBoundaryUvs)
        const insideHole = domainInnerBoundaryUvs.some(
            (loop) => PlanarGeometry.pointInsidePolygon(centroid, loop) && !StructuredBsplinePolygon.pointOnPolygonBoundary2D(centroid, loop)
        )
        if (!insideOuter || insideHole) {
            continue
        }

        filteredIndices.push(...triangle)
        if (Array.isArray(triangulation.triangleOrders)) {
            filteredTriangleOrders.push(triangulation.triangleOrders[triangleIndex])
        }
    }

    return {
        ...triangulation,
        indices: filteredIndices,
        triangleOrders: Array.isArray(triangulation.triangleOrders) ? filteredTriangleOrders : undefined,
        // The replay state still contains the discarded external triangles. Rebuild it lazily from
        // the filtered triangle buffer when the first control-node batch is inserted.
        replayState: undefined
    }
}

/**
 * Builds a node-position override array for deflection-control replay.
 *
 * Boundary mesh nodes are stored as exact 3D edge points. Interior nodes are evaluated on
 * the support surface, so only the leading boundary node segment needs explicit positions.
 *
 * @param {number[][]|null|undefined} boundaryNodePositions Exact boundary node positions.
 * @param {number} nodeCount Current triangulation node count.
 * @returns {Array<number[]|null>|null} Position overrides aligned with triangulation nodes.
 * @private
 */
export function buildBoundaryNodePositionOverrides(boundaryNodePositions, nodeCount) {
    if (!Array.isArray(boundaryNodePositions) || boundaryNodePositions.length === 0 || nodeCount <= 0) {
        return null
    }

    const nodePositions = new Array(nodeCount).fill(null)
    for (let index = 0; index < nodeCount && index < boundaryNodePositions.length; index += 1) {
        nodePositions[index] = boundaryNodePositions[index]
    }
    return nodePositions
}
