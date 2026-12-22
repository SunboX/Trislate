/**
 * Enumerates the meshes in an unexpanded compound in assembly traversal order.
 * Each solid and free shell owns a mesh. All faces outside shells share one standalone mesh.
 * @param {object[]} meshes Already located child geometry in topological shape traversal order.
 * @returns {object[]} Meshes owned by this compound label.
 */
export function enumerateUnlabelledCompoundMeshes(meshes) {
    const solids = []
    const shells = []
    let standalone = null
    for (const mesh of meshes) {
        if (mesh.sourceShapeKind === 'solid' && !mesh.sourceHasFreeBoundary) {
            solids.push({ ...mesh, name: '' })
        } else if (mesh.sourceShapeKind === 'solid' || mesh.sourceShapeKind === 'shell') {
            shells.push({ ...mesh, name: '' })
        } else {
            standalone ??= { name: '', attributes: { position: { array: [] }, normal: { array: [] } }, index: { array: [] }, brep_faces: [] }
            const firstNode = standalone.attributes.position.array.length / 3
            const firstTriangle = standalone.index.array.length / 3
            for (const value of mesh.attributes.position.array) {
                standalone.attributes.position.array.push(value)
            }
            // A compound may combine an analytic face with an already tessellated
            // face. Each retained direction follows the same concatenation as its node.
            if (mesh.attributes.surfaceNormal && !standalone.attributes.surfaceNormal) {
                standalone.attributes.surfaceNormal = { array: [...standalone.attributes.normal.array] }
            }
            if (standalone.attributes.surfaceNormal) {
                const directions = mesh.attributes.surfaceNormal ?? mesh.attributes.normal
                for (const value of directions.array) {
                    standalone.attributes.surfaceNormal.array.push(value)
                }
            }
            for (const value of mesh.attributes.normal.array) {
                standalone.attributes.normal.array.push(value)
            }
            for (const index of mesh.index.array) {
                standalone.index.array.push(index + firstNode)
            }
            for (const face of mesh.brep_faces) {
                standalone.brep_faces.push({ ...face, first: firstTriangle + face.first, last: firstTriangle + face.last })
            }
        }
    }
    return standalone ? [...solids, ...shells, standalone] : [...solids, ...shells]
}
