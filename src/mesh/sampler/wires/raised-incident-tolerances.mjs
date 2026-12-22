/**
 * Retains each owning physical face once per edge or vertex identity, in traversal order.
 * @param {Map<unknown, unknown>} adjacencies Adjacencies used by the operation.
 * @param {unknown} id Identity used to look up or register this item.
 * @param {number} face Transferred face or face occurrence being processed.
 * @returns {void}
 */
function recordOwner(adjacencies, id, face) {
    let faces = adjacencies.get(id)
    if (!faces) {
        adjacencies.set(id, (faces = []))
    }
    if (faces.at(-1) !== face) {
        faces.push(face)
    }
}

/**
 * Indexes the topology of the provenance-checked, shape-owned tolerance publication.
 * @param {object} owners Owners used by the operation.
 * @returns {{ edges: Map<unknown, unknown>, vertices: Map<unknown, unknown>, faces: unknown[] }} Face tolerances.
 */
function indexFaceTolerances(owners) {
    const edges = new Map()
    const vertices = new Map()
    const faces = []
    const encountered = new Set()
    for (const adjacent of owners.values()) {
        for (const owner of adjacent) {
            if (encountered.has(owner.faceId)) {
                continue
            }
            encountered.add(owner.faceId)
            const face = faces.length
            faces.push(owner)
            for (const bound of owner.faceBoundEdges ?? [owner.boundEdges ?? []]) {
                for (const edge of bound) {
                    recordOwner(edges, edge.id, face)
                    recordOwner(vertices, edge.startVertexId, face)
                    recordOwner(vertices, edge.endVertexId, face)
                }
            }
        }
    }
    return { edges, vertices, faces }
}

/**
 * Recomputes face maxima whose edge or vertex input increased after the preceding full publication.
 * @param {Map<number, unknown[]>} owners Owners used by the operation.
 * @param {never[]|null} raisedEdges Raised edges used by the operation.
 * @param {never[]|null} raisedVertices Raised vertices used by the operation.
 * @param {(owner: unknown) => void} publishFace Publish face used by the operation.
 * @param {null} [previousIndex=null] Index or identity for previous.
 * @returns {{ edges: Map<unknown, unknown>, vertices: Map<unknown, unknown>, faces: unknown[] }|null} Value, or null when unavailable.
 */
export function publishRaisedIncidentTolerances(owners, raisedEdges, raisedVertices, publishFace, previousIndex = null) {
    if (raisedEdges.length === 0 && raisedVertices.length === 0) {
        return previousIndex
    }
    const index = previousIndex ?? indexFaceTolerances(owners)
    const affected = new Set()
    for (const edge of raisedEdges) {
        for (const face of index.edges.get(edge) ?? []) {
            affected.add(face)
        }
    }
    for (const vertex of raisedVertices) {
        for (const face of index.vertices.get(vertex) ?? []) {
            affected.add(face)
        }
    }
    // Preserve insertion order when a formerly invalid input becomes a finite face tolerance for the first time.
    for (const face of [...affected].sort((first, second) => first - second)) {
        publishFace(index.faces[face])
    }
    return index
}
