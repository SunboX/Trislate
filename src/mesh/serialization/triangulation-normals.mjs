/**
 * Computes stored vertex normals before applying the placement and face orientation.
 * @param {number[][]} positions Stored face-local nodes in transferred units.
 * @param {number[]} indices Output-oriented triangles.
 * @param {boolean} [sameSense=true] Whether output triangles retain the stored orientation.
 * @returns {number[][]} Unlocated unit direction values.
 */
export function computeStoredTriangulationNormals(positions, indices, sameSense = true) {
    // Store three consecutive single-precision components per node.
    // Typed stores perform the same float rounding without one scratch array per node.
    const normals = new Float32Array(positions.length * 3)
    for (let offset = 0; offset < indices.length; offset += 3) {
        const first = positions[indices[offset]]
        const second = positions[indices[offset + (sameSense ? 1 : 2)]]
        const third = positions[indices[offset + (sameSense ? 2 : 1)]]
        const ax = second[0] - first[0]
        const ay = second[1] - first[1]
        const az = second[2] - first[2]
        const bx = third[0] - first[0]
        const by = third[1] - first[1]
        const bz = third[2] - first[2]
        const x = Math.fround(ay * bz - az * by)
        const y = Math.fround(az * bx - ax * bz)
        const z = Math.fround(ax * by - ay * bx)
        for (let corner = 0; corner < 3; corner += 1) {
            const nodeOffset = indices[offset + corner] * 3
            normals[nodeOffset] += x
            normals[nodeOffset + 1] += y
            normals[nodeOffset + 2] += z
        }
    }

    const result = new Array(positions.length)
    for (let index = 0; index < result.length; index += 1) {
        const offset = index * 3
        result[index] = normalizeTriangulationNormal(normals[offset], normals[offset + 1], normals[offset + 2])
    }
    return result
}

/**
 * Normalizes the vector in single precision, then normalizes the resulting direction in double precision.
 *
 * @param {number} nx Accumulated float X component.
 * @param {number} ny Accumulated float Y component.
 * @param {number} nz Accumulated float Z component.
 * @returns {number[]} Unit shading direction.
 * @private
 */
function normalizeTriangulationNormal(nx, ny, nz) {
    const xx = Math.fround(nx * nx)
    const yy = Math.fround(ny * ny)
    const zz = Math.fround(nz * nz)
    const modulus = Math.fround(Math.sqrt(Math.fround(Math.fround(xx + yy) + zz)))
    if (modulus === 0) {
        return [0, 0, 1]
    }

    // Use a single-precision reciprocal so multiplication rounds in the same order for each component.
    const inverse = Math.fround(1 / modulus)
    const x = Math.fround(nx * inverse)
    const y = Math.fround(ny * inverse)
    const z = Math.fround(nz * inverse)
    const length = Math.sqrt(x * x + y * y + z * z)
    return [x / length, y / length, z / length]
}
