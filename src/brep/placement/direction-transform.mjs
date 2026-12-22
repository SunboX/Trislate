/**
 * Transforms a direction by its occurrence placement.
 * Multiply by the matrix, then divide by the 3D norm (the square root of
 * the ordered squared-component sum). Math.hypot's scaled norm changes unit-axis
 * coordinates by an ULP and can change analytic support boxes and edge deflections.
 * @param {number[]} direction Analytic unit direction.
 * @param {number[][]} matrix Occurrence matrix retaining its unscaled rotation when scaled.
 * @returns {number[]} Transformed direction.
 */
export function transformDirection(direction, matrix) {
    // Apply the unscaled linear part, normalize, then reverse for a
    // negative scale. The composed affine coefficients have already rounded each product.
    const rotation = matrix.homogeneousRotation ?? matrix
    const isTranslation = !matrix.homogeneousRotation && matrix
        .slice(0, 3)
        .every((row, axis) => row.slice(0, 3).every((value, column) => value === Number(axis === column)))
    if (isTranslation) {
        return direction.slice()
    }
    const result = rotation.slice(0, 3).map((row) => row[0] * direction[0] + row[1] * direction[1] + row[2] * direction[2])
    const modulus = Math.sqrt(result[0] * result[0] + result[1] * result[1] + result[2] * result[2])
    const transformed = result.map((value) => value / modulus)
    return matrix.uniformScale < 0 ? transformed.map((value) => -value) : transformed
}
