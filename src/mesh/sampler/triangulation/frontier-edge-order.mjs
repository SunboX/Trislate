import { PlanarGeometry } from '../planar/geometry-utils.mjs'

/**
 * Resolves frontier-link allocation order from topological edge and curve directions.
 *
 * The mesher registers each topological edge's segments in the supporting curve's parameter direction,
 * even when the material-side wire traverses that edge in reverse. Its packed frontier map then
 * processes links in that allocation order. Reconstructing the edge groups from their shared
 * topological endpoints preserves that ordering for any sampled trim loop.
 *
 * @param {object[]} edges Ordered topological edge descriptors.
 * @param {{position: number[], uv?: number[]}[]} orientedLoop Material-oriented boundary samples.
 * @returns {number[][]|null} Ordered oriented frontier pairs, or `null` when the topology cannot be reconstructed unambiguously.
 */
export function resolveCurveOrderedFrontierEdges(edges, orientedLoop) {
    const pointCount = orientedLoop?.length ?? 0
    if ((edges?.length ?? 0) === 0 || pointCount < 3) {
        return null
    }

    const topologicalVertexIndexes = []
    for (let pointIndex = 0; pointIndex < pointCount; pointIndex += 1) {
        const position = orientedLoop[pointIndex]?.position
        if (edges.some((edge) => PlanarGeometry.pointsEqual(position, edge?.start) || PlanarGeometry.pointsEqual(position, edge?.end))) {
            topologicalVertexIndexes.push(pointIndex)
        }
    }
    if (topologicalVertexIndexes.length !== edges.length) {
        return null
    }

    const usedEdgeIndexes = new Set()
    const groups = []
    for (let vertexOrder = 0; vertexOrder < topologicalVertexIndexes.length; vertexOrder += 1) {
        const startIndex = topologicalVertexIndexes[vertexOrder]
        const endIndex = topologicalVertexIndexes[(vertexOrder + 1) % topologicalVertexIndexes.length]
        const startPosition = orientedLoop[startIndex].position
        const endPosition = orientedLoop[endIndex].position
        const sourceEdgeIndex = edges.findIndex(
            (edge, edgeIndex) =>
                !usedEdgeIndexes.has(edgeIndex) &&
                ((PlanarGeometry.pointsEqual(startPosition, edge?.start) && PlanarGeometry.pointsEqual(endPosition, edge?.end)) ||
                    (PlanarGeometry.pointsEqual(startPosition, edge?.end) && PlanarGeometry.pointsEqual(endPosition, edge?.start)))
        )
        if (sourceEdgeIndex < 0) {
            return null
        }

        const edge = edges[sourceEdgeIndex]
        const followsTopologicalEdge = PlanarGeometry.pointsEqual(startPosition, edge.start) && PlanarGeometry.pointsEqual(endPosition, edge.end)
        const segments = []
        for (let pointIndex = startIndex; pointIndex !== endIndex; pointIndex = (pointIndex + 1) % pointCount) {
            segments.push([pointIndex, (pointIndex + 1) % pointCount])
            if (segments.length > pointCount) {
                return null
            }
        }
        if (segments.length === 0) {
            return null
        }

        usedEdgeIndexes.add(sourceEdgeIndex)
        groups.push({
            sourceEdgeIndex,
            followsTopologicalEdge,
            curveMatchesTopologicalEdge: edge.curveMatchesEdgeOrientation !== false,
            segments
        })
    }
    if (usedEdgeIndexes.size !== edges.length || groups.some((group) => group.followsTopologicalEdge !== groups[0].followsTopologicalEdge)) {
        return null
    }

    const followsTopologicalLoop = groups[0].followsTopologicalEdge
    groups.sort((left, right) =>
        followsTopologicalLoop ? left.sourceEdgeIndex - right.sourceEdgeIndex : right.sourceEdgeIndex - left.sourceEdgeIndex
    )
    return groups.flatMap((group) =>
        group.curveMatchesTopologicalEdge === group.followsTopologicalEdge ? group.segments : group.segments.slice().reverse()
    )
}
