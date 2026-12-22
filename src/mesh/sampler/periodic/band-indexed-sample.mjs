/**
 * Reverses triangle winding in-place.
 *
 * @param {number[]} indices Triangle indices.
 * @private
 * @returns {void}
 */
export function reverseTriangleWinding(indices) {
    for (let index = 0; index < indices.length; index += 3) {
        const second = indices[index + 1]
        indices[index + 1] = indices[index + 2]
        indices[index + 2] = second
    }
}

/**
 * Compacts an indexed sample by removing unused grid vertices.
 *
 * @param {number[][]} positions Source positions.
 * @param {number[][]} normals Source normals.
 * @param {number[]} indices Source indices.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Compacted sample.
 * @private
 */
export function compactIndexedSample(positions, normals, indices) {
    const remap = new Map()
    const compactPositions = []
    const compactNormals = []
    const compactIndices = []
    for (const index of indices) {
        let compactIndex = remap.get(index)
        if (compactIndex === undefined) {
            compactIndex = compactPositions.length
            remap.set(index, compactIndex)
            compactPositions.push(positions[index])
            compactNormals.push(normals[index])
        }
        compactIndices.push(compactIndex)
    }

    return {
        positions: compactPositions,
        normals: compactNormals,
        indices: compactIndices
    }
}
