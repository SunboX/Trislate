const removedChildrenByOwners = new WeakMap()

/**
 * Records the face-local short edge repair removal after a shared physical edge was split.
 * Missing seam repair cleans the repaired face; another owner can still retain the
 * closed replacement child. That unmatched physical edge makes the body a shell.
 * @param {object} settings Operation-scoped edge owners.
 * @param {number} faceId Repaired face identity.
 * @param {number} edgeId Original shared physical edge identity.
 * @param {number[]} interval Original curve-parameter interval of the removed child.
 * @returns {void}
 */
export function recordComposedSmallEdgeRemoval(settings, faceId, edgeId, interval) {
    const owners = settings.edgeOwnerSamplingInputs
    if (!(owners instanceof Map) || !(faceId > 0) || !(edgeId > 0)) {
        return
    }
    let removed = removedChildrenByOwners.get(owners)
    if (!removed) {
        removedChildrenByOwners.set(owners, (removed = new Map()))
    }
    const key = `${edgeId}:${interval.join(':')}`
    let entry = removed.get(key)
    if (!entry) {
        removed.set(key, (entry = { edgeId, faces: new Set() }))
    }
    entry.faces.add(faceId)
}

/**
 * Tests incidence of repaired physical children within one emitted body.
 * Unchanged edges retain the topology builder's existing boundary result. Here
 * only children removed locally by short edge repair need new incidence counting.
 * @param {object[]} faces Body faces.
 * @param {object} settings Shared operation owner map.
 * @returns {boolean} Whether a repaired child has exactly one remaining owner.
 */
export function hasComposedFreeBoundary(faces, settings) {
    const owners = settings.edgeOwnerSamplingInputs
    const removed = removedChildrenByOwners.get(owners)
    if (!removed) {
        return false
    }
    const bodyFaces = new Set(faces.map((face) => face.id))
    for (const entry of removed.values()) {
        const byFace = new Map((owners.get(entry.edgeId) ?? []).map((owner) => [owner.faceId, owner]))
        let incidence = 0
        for (const [faceId, owner] of byFace) {
            if (!bodyFaces.has(faceId) || entry.faces.has(faceId)) {
                continue
            }
            incidence += (owner.faceBoundEdges ?? []).flat().filter((edge) => edge.id === entry.edgeId).length
        }
        if (incidence === 1) {
            return true
        }
    }
    return false
}
