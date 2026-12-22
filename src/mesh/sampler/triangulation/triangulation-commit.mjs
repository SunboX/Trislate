/**
 * Collects public nodes in triangle collection order.
 *
 * Initialization binds every frontier node before meshing. Triangle traversal
 * then binds previously unbound interior nodes on their first occurrence in the
 * unoriented domain triangles. Failed range allocations stay available
 * during control but never become public nodes unless an element references them.
 *
 * @param {number[]} indices Domain triangle node indices, before face reversal.
 * @param {number[]} frontierIndices Registered frontier indices in binding order.
 * @returns {{sourceIndices: number[], indices: number[]}} Public allocation order and remapped triangles.
 */
export function collectTriangulationNodes(indices, frontierIndices) {
    const sourceIndices = frontierIndices.slice()
    const bindings = new Map(sourceIndices.map((sourceIndex, publicIndex) => [sourceIndex, publicIndex]))
    const publicIndices = indices.map((sourceIndex) => {
        if (!bindings.has(sourceIndex)) {
            bindings.set(sourceIndex, sourceIndices.length)
            sourceIndices.push(sourceIndex)
        }
        return bindings.get(sourceIndex)
    })
    return { sourceIndices, indices: publicIndices }
}
