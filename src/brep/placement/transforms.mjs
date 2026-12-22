import { Vector3 } from './vector3-utils.mjs'

/** Applies and composes affine matrices for transferred geometry. */
export class AffineTransform {
    /**
     * Creates a 4x4 identity transform matrix.
     *
     * @returns {number[][]} Identity matrix in row-major form.
     */
    static identity() {
        return [
            [1, 0, 0, 0],
            [0, 1, 0, 0],
            [0, 0, 1, 0],
            [0, 0, 0, 1]
        ]
    }

    /**
     * Multiplies two 4x4 affine transform matrices.
     *
     * @param {number[][]} left Left-hand matrix.
     * @param {number[][]} right Right-hand matrix.
     * @returns {number[][]} Product matrix representing `left * right`.
     */
    static multiplyMatrix4(left, right) {
        const result = AffineTransform.identity()
        for (let row = 0; row < 4; row += 1) {
            for (let column = 0; column < 4; column += 1) {
                result[row][column] = 0
                for (let index = 0; index < 4; index += 1) {
                    result[row][column] += left[row][index] * right[index][column]
                }
            }
        }
        return result
    }

    /**
     * Applies an affine transform matrix to a point.
     *
     * @param {number[]} point Source 3D point.
     * @param {number[][]} [matrix=identityMatrix4()] Transform matrix.
     * @returns {number[]} Transformed point.
     */
    static point(point, matrix = AffineTransform.identity()) {
        return [
            matrix[0][0] * point[0] + matrix[0][1] * point[1] + matrix[0][2] * point[2] + matrix[0][3],
            matrix[1][0] * point[0] + matrix[1][1] * point[1] + matrix[1][2] * point[2] + matrix[1][3],
            matrix[2][0] * point[0] + matrix[2][1] * point[1] + matrix[2][2] * point[2] + matrix[2][3]
        ]
    }

    /**
     * Handles identity and translation directly before general affine point transformation.
     * Identity performs no operations, preserving zero signs from geometric transfer.
     * @param {number[]} point Working point.
     * @param {number[][]} matrix Occurrence matrix.
     * @param {number|null} [computedForm=null] Stored 3D transformation construction form.
     * @returns {number[]} Transformed point.
     */
    static evaluatedPosition(point, matrix = AffineTransform.identity(), computedForm = null) {
        const translationOnly = matrix
            .slice(0, 3)
            .every((row, axis) => row.slice(0, 3).every((value, column) => value === Number(axis === column)))
        if (translationOnly && (computedForm == null || computedForm === 0 || computedForm === 2)) {
            return matrix.slice(0, 3).every((row) => row[3] === 0) ? point.slice() : point.map((value, axis) => value + matrix[axis][3])
        }
        return AffineTransform.point(point, matrix)
    }

    /**
     * Applies the rotational component of a transform to a direction vector.
     *
     * @param {number[]} direction Source direction vector.
     * @param {number[][]} [matrix=identityMatrix4()] Transform matrix.
     * @returns {number[]} Normalized transformed direction.
     */
    static direction(direction, matrix = AffineTransform.identity()) {
        return Vector3.normalize([
            matrix[0][0] * direction[0] + matrix[0][1] * direction[1] + matrix[0][2] * direction[2],
            matrix[1][0] * direction[0] + matrix[1][1] * direction[1] + matrix[1][2] * direction[2],
            matrix[2][0] * direction[0] + matrix[2][1] * direction[1] + matrix[2][2] * direction[2]
        ])
    }

    /**
     * Applies an occurrence's direction transform and restores unit length.
     *
     * @param {number[]} normal Local direction.
     * @param {number[][]} matrix Occurrence transform.
     * @param {number|null} [computedForm=null] Stored transformation type when its construction history is known.
     * @returns {number[]} Transformed unit direction.
     * @internal
     */
    static transformedDirectionVector(normal, matrix = AffineTransform.identity(), computedForm = null) {
        // Identity, translation and uniform scaling need no second normalization.
        if (
            (computedForm == null || computedForm === 0 || computedForm === 2 || computedForm === 3 || computedForm === 6) &&
            matrix[0][1] === 0 &&
            matrix[0][2] === 0 &&
            matrix[1][0] === 0 &&
            matrix[1][2] === 0 &&
            matrix[2][0] === 0 &&
            matrix[2][1] === 0 &&
            matrix[0][0] === matrix[1][1] &&
            matrix[0][0] === matrix[2][2]
        ) {
            return matrix[0][0] < 0 ? normal.map((value) => -value) : normal
        }
        const x = matrix[0][0] * normal[0] + matrix[0][1] * normal[1] + matrix[0][2] * normal[2]
        const y = matrix[1][0] * normal[0] + matrix[1][1] * normal[1] + matrix[1][2] * normal[2]
        const z = matrix[2][0] * normal[0] + matrix[2][1] * normal[1] + matrix[2][2] * normal[2]
        const length = Math.sqrt(x * x + y * y + z * z)
        return length === 0 ? [0, 0, 0] : [x / length, y / length, z / length]
    }
}
