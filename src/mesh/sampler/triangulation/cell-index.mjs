/**
 * Returns the signed 32-bit grid index of one coordinate.
 * Reduce large offsets modulo the signed 32-bit limit of the same sign before conversion.
 * A non-finite quotient maps to the minimum signed index.
 * @param {number} coordinate Coordinate in the indexed space.
 * @param {number} cellSize Cell size along this axis.
 * @returns {number} Integer cell coordinate.
 */
export function computedCellIndex(coordinate, cellSize) {
    const index = coordinate / cellSize
    if (index >= -2147483647 && index <= 2147483646) {
        return index | 0
    }
    if (!Number.isFinite(index)) {
        return -2147483648
    }
    return (index % (index > 0 ? 2147483647 : -2147483648)) | 0
}
