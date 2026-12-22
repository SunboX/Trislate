/**
 * Resolves every oriented face use before assembly and topology transfer.
 * Ordinary STEP shell transfer reads FACE_SURFACE members and skips ORIENTED_FACE.
 * @param {object} document Linked STEP document owned by this read.
 * @returns {void}
 */
export function expandOrientedFaceOccurrences(document) {
    for (const occurrence of document.entities.values()) {
        if (occurrence.name !== 'ORIENTED_FACE' || occurrence.expandedOrientedFace !== undefined) {
            continue
        }
        const path = []
        let face = occurrence
        while (face?.name === 'ORIENTED_FACE' && face.expandedOrientedFace === undefined) {
            path.push(face)
            // An unresolved use encountered again on this walk closes a cycle.
            face.expandedOrientedFace = null
            face = face.linkedArgs?.[2]
        }
        let resolved = face?.name === 'ADVANCED_FACE' || face?.name === 'FACE_SURFACE'
            ? { element: face, reversed: false }
            : face?.expandedOrientedFace ?? null
        for (let index = path.length - 1; index >= 0; index--) {
            const use = path[index]
            const orientation = use.linkedArgs?.[3]
            if (orientation === '.F.' || orientation === false) {
                if (resolved) {
                    resolved = { element: resolved.element, reversed: !resolved.reversed }
                }
            } else if (orientation !== '.T.' && orientation !== true) {
                resolved = null
            }
            use.expandedOrientedFace = resolved
        }
    }
}
