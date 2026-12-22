/**
 * Determines whether a nondegenerate edge has only one face occurrence in a shell.
 * Shell orientation check lists such an edge as free. An edge that occurs
 * twice in the same direction is a bad edge there, but no free one.
 * @param {{bounds: {edges: {id: number, startVertexId: number, endVertexId: number, curveType: string, sourceCurveType?: string, degenerated?: boolean}[]}[]}[]} faces
 * Transferred component faces and their oriented edge occurrences.
 * @returns {boolean} Whether a nondegenerate edge belongs to only one face in this component.
 */
export function hasFreeShellBoundary(faces) {
    const owners = new Map()
    for (const face of faces) {
        for (const bound of face.bounds) {
            for (const edge of bound.edges) {
                if (edge.degenerated || (edge.startVertexId === edge.endVertexId && edge.curveType === 'LINE')) {
                    continue
                }
                // Polygon loop transfer reuses the edge bound to a vertex pair.
                // Its per-face synthetic descriptor ID is not that shared
                // Topological edge identity (the shell traversal uses the same pair).
                const first = edge.startVertexId
                const last = edge.endVertexId
                const key =
                    edge.sourceCurveType === 'POLY_LOOP' ? `vertices:${Math.min(first, last)}:${Math.max(first, last)}` : `edge:${edge.id}`
                owners.set(key, (owners.get(key) ?? 0) + 1)
            }
        }
    }
    for (const count of owners.values()) {
        if (count === 1) {
            return true
        }
    }
    return false
}
