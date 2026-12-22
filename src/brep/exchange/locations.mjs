/**
 * Composes two row-major affine placements with implicit final row [0, 0, 0, 1].
 * @param {number[]} left Parent placement.
 * @param {number[]} right Placement in the parent frame.
 * @returns {number[]} New 3×4 placement applying right before left.
 */
export function multiplyLocations(left, right) {
    const product = []
    for (let row = 0; row < 12; row += 4) {
        for (let col = 0; col < 4; col++) {
            const value = left[row] * right[col] + left[row + 1] * right[col + 4] + left[row + 2] * right[col + 8]
            product.push(col === 3 ? value + left[row + 3] : value)
        }
    }
    return product
}

/**
 * Validates the similarity constraint on a stored placement. The three basis rows
 * must be orthogonal and have one common nonzero length, even for reflections.
 * @param {number[]} matrix Flat row-major 3×4 placement.
 * @returns {void}
 * @throws {SyntaxError} For non-finite, singular, sheared or nonuniform placements.
 */
export function validateLocation(matrix) {
    const scale = Math.hypot(matrix[0], matrix[1], matrix[2])
    if (!matrix.every(Number.isFinite) || !(scale > 0) || !Number.isFinite(scale)) {
        throw new SyntaxError('Invalid BREP placement')
    }
    // Normalize before testing the Gram matrix to avoid squaring extreme scales.
    // Allow roundoff from decimal storage of the rotation components.
    const normalized = matrix.map((value) => value / scale)
    for (let row = 0; row < 12; row += 4) {
        for (let col = row; col < 12; col += 4) {
            const dot =
                normalized[row] * normalized[col] + normalized[row + 1] * normalized[col + 1] + normalized[row + 2] * normalized[col + 2]
            if (!(Math.abs(dot - Number(row === col)) <= Math.sqrt(Number.EPSILON))) {
                throw new SyntaxError('Inconsistent BREP placement axes')
            }
        }
    }
}

/**
 * Inverts a validated similarity using the transpose of its orthogonal factor.
 * @param {number[]} matrix Flat 3×4 similarity.
 * @returns {number[]} Inverse including translation in the inverse frame.
 */
function inverseLocation(matrix) {
    const scale = Math.hypot(matrix[0], matrix[1], matrix[2])
    const inverse = []
    for (let col = 0; col < 3; col++) {
        const x = matrix[col] / scale / scale
        const y = matrix[col + 4] / scale / scale
        const z = matrix[col + 8] / scale / scale
        inverse.push(x, y, z, -(x * matrix[3] + y * matrix[7] + z * matrix[11]))
    }
    return inverse
}

/**
 * Accumulates a signed integer power by squaring. A zero power leaves the
 * previous location unchanged. Neither input is modified.
 * @param {number[]} parent Accumulated placement in file order.
 * @param {number[]} matrix Previously defined placement.
 * @param {number} exponent Signed integer exponent from a compound location record.
 * @returns {number[]} Requested power applied after the previously accumulated placement.
 */
export function prependLocationPower(parent, matrix, exponent) {
    let factor = exponent < 0 ? inverseLocation(matrix) : matrix
    let result = parent
    for (let remaining = Math.abs(exponent); remaining > 0; remaining = Math.floor(remaining / 2)) {
        if (remaining % 2 === 1) {
            result = multiplyLocations(factor, result)
        }
        if (remaining > 1) {
            factor = multiplyLocations(factor, factor)
        }
    }
    return result
}
