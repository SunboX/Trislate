/**
 * Extracts the ordered simple boundary loop from one sampled triangle mesh.
 *
 * @param {{indices: number[]}} sample Sampled face geometry.
 * @returns {number[]} Ordered boundary vertex indices, or an empty array for a mesh without one simple boundary.
 */
export function resolveMeshBoundaryLoop(sample) {
    const edgeCounts = new Map()
    for (let index = 0; index < sample.indices.length; index += 3) {
        const triangle = [sample.indices[index], sample.indices[index + 1], sample.indices[index + 2]]
        for (const [corner, first] of triangle.entries()) {
            const second = triangle[(corner + 1) % 3]
            const key = first < second ? `${first}:${second}` : `${second}:${first}`
            edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
        }
    }

    const adjacency = new Map()
    for (const [key, count] of edgeCounts) {
        if (count === 1) {
            const [first, second] = key.split(':').map(Number)
            adjacency.set(first, [...(adjacency.get(first) ?? []), second])
            adjacency.set(second, [...(adjacency.get(second) ?? []), first])
        }
    }
    if (adjacency.size < 3 || [...adjacency.values()].some((neighbors) => neighbors.length !== 2)) {
        return []
    }

    const start = Math.min(...adjacency.keys())
    const loop = [start]
    let previous = null
    let current = start
    while (true) {
        const next = adjacency.get(current).find((candidate) => candidate !== previous)
        if (next === undefined || next === start) {
            break
        }
        loop.push(next)
        previous = current
        current = next
    }
    return loop.length === adjacency.size ? loop : []
}

/**
 * Splits one closed boundary polygon at the topological edge endpoints of a single-wire face.
 *
 * @param {object} face Face descriptor whose first bound is the boundary.
 * @param {number[][]} positions Ordered boundary positions in either direction.
 * @returns {Map<number, number[][]>|null} Points by edge id, or null when the polygon does not follow the wire.
 */
export function splitBoundaryByEdge(face, positions) {
    return splitOrientedBoundary(face, positions) ?? splitOrientedBoundary(face, positions.toReversed())
}

/**
 * Splits one boundary polygon that should follow the wire direction.
 *
 * @param {object} face Face descriptor whose first bound is the boundary.
 * @param {number[][]} positions Ordered boundary positions.
 * @returns {Map<number, number[][]>|null} Points by edge id, or null when the edge spans do not cover the polygon once.
 */
function splitOrientedBoundary(face, positions) {
    const pointsByEdge = new Map()
    let totalSegments = 0
    for (const edge of face.bounds[0].edges) {
        const start = nearestPositionIndex(positions, edge.start)
        const segmentCount = (nearestPositionIndex(positions, edge.end) - start + positions.length) % positions.length
        if (segmentCount === 0) {
            return null
        }
        const points = Array.from({ length: segmentCount + 1 }, (_, offset) => positions[(start + offset) % positions.length])
        pointsByEdge.set(
            edge.id,
            points.filter((point, index) => index === 0 || distance(points[index - 1], point) >= 1e-9).map((point) => point.slice())
        )
        totalSegments += segmentCount
    }
    return totalSegments === positions.length ? pointsByEdge : null
}

/**
 * Finds the boundary position nearest to one topological endpoint.
 *
 * @param {number[][]} positions Ordered boundary positions.
 * @param {number[]} target Endpoint position.
 * @returns {number} Index of the first nearest position.
 */
function nearestPositionIndex(positions, target) {
    const distances = positions.map((position) => distance(position, target))
    return distances.indexOf(Math.min(...distances))
}

/**
 * Measures the distance between two 3D points.
 *
 * @param {number[]} first First point.
 * @param {number[]} second Second point.
 * @returns {number} Euclidean distance.
 */
function distance(first, second) {
    return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2])
}
