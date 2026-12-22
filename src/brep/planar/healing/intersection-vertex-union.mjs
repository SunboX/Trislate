/**
 * Merges the closest pair of vertices using a strict distance comparison.
 * The first edge's vertex keeps its coordinates. Only the second edge and its
 * two wire neighbors receive copied edge handles with that vertex installed.
 * @param {object} first First oriented edge.
 * @param {object[]} wire Second wire's edge occurrences.
 * @param {number} index Intersected occurrence in the second wire.
 * @param {Function} replaceVertices Copies edges with replacement vertices and records the new topology.
 * @returns {boolean} Whether a pair was merged.
 */
export function unionPlanarIntersectionVertices(first, wire, index, replaceVertices) {
    const second = wire[index]
    const distances = first.vertices.flatMap((a) => second.vertices.map((b) => distance(a.point, b.point)))
    const [d11, d12, d21, d22] = distances
    const selected = d11 < d12 && d11 < d21 && d11 < d22 ? 0 : d12 < d21 && d12 < d22 ? 1 : d21 < d22 ? 2 : 3
    const source = first.vertices[Math.floor(selected / 2)],
        original = second.vertices[selected % 2]
    const tolerance = Math.max(source.tolerance, original.tolerance)
    if (source === original || !(distances[selected] < tolerance)) {
        return false
    }
    source.tolerance = Math.max(source.tolerance, tolerance)
    const currentVertices = second.vertices.slice()
    currentVertices[selected % 2] = source
    replaceVertices(wire, index, currentVertices)
    const previous = index > 0 ? index - 1 : wire.length - 1
    const next = index < wire.length - 1 ? index + 1 : 0
    const neighbors = [wire[previous], wire[next]]
    for (let neighbor = 0; neighbor < 2; neighbor++) {
        const old = neighbors[neighbor]
        for (let end = 0; end < 2; end++) {
            if (old.vertices[end] !== original) {
                continue
            }
            const vertices = old.vertices.slice()
            vertices[end] = source
            replaceVertices(wire, neighbor ? next : previous, vertices)
        }
    }
    return true
}

/**
 * Computes 3D point distance in coordinate order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, second) {
    const x = first[0] - second[0],
        y = first[1] - second[1],
        z = first[2] - second[2]
    return Math.sqrt(x * x + y * y + z * z)
}
