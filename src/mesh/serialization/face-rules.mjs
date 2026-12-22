/**
 * Retains the face order established by STEP transfer and shell repair.
 *
 * Shell extraction determines order from healed edge occurrences before meshing.
 * Surface pole counts, sampled triangles and nearby face types cannot establish
 * a different traversal at serialization time.
 *
 * @param {{face: object, sample: object}[]} faceEntries Sampled faces in healed shell order.
 * @returns {{face: object, sample: object}[]} Entries retaining that topological order.
 */
export function orderFaceEntries(faceEntries) {
    return faceEntries.slice()
}
