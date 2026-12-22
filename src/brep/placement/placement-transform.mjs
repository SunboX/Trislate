import { AffineTransform } from './transforms.mjs'
import { PlacementFrames } from '../../assembly/semantic-builder/shared-utils.mjs'

/** @import { ShapePlacement, PlacementMatrix } from './types.mjs' */

/** Applies placement transforms and resolves their composition form. */
export class PlacementTransform {
    /**
     * Applies coordinate transformation to a working point. A similarity retains its
     * orthogonal matrix, scalar multiplier and translation as separate operations.
     * @param {number[]} point Point in working units.
     * @param {PlacementMatrix} matrix Occurrence matrix with optional retained scale and orthogonal axes.
     * @returns {number[]} Located point in working units.
     */
    static transformPlacedPoint(point, matrix) {
        if (!matrix.homogeneousRotation) {
            return AffineTransform.point(point, matrix)
        }
        return PlacementFrames.multiplyMatrixVector3(matrix.homogeneousRotation, point).map((value, axis) => value * matrix.uniformScale + matrix[axis][3])
    }

    /**
     * Composes the identity, translation and compound rigid forms used by STEP transfer.
     * Preserves the composition history and computes each matrix entry as a three-term dot product.
     * A generic 4x4 accumulation adds zero terms that erase observable zero signs.
     * @param {ShapePlacement} left Parent occurrence transform.
     * @param {ShapePlacement} right Child occurrence transform applied first to local geometry.
     * @returns {ShapePlacement} Composed placement, retaining similarity components when applicable.
     */
    static multiplyPlacementTransforms(left, right) {
        if (right.form === 0 || left.form === 0) {
            const source = right.form === 0 ? left : right
            const result = { matrix: source.matrix.map((row) => row.slice()), form: source.form }
            if (source.uniformScale !== undefined) {
                result.uniformScale = source.uniformScale
                result.homogeneousRotation = source.homogeneousRotation
            }
            return result
        }
        if (left.uniformScale !== undefined || right.uniformScale !== undefined) {
            return PlacementTransform.#multiplyScaledPlacements(left, right)
        }
        const a = left.matrix
        const b = right.matrix
        const matrix = AffineTransform.identity()
        if (left.form === 2) {
            for (let row = 0; row < 3; row += 1) {
                for (let column = 0; column < 3; column += 1) {
                    matrix[row][column] = b[row][column]
                }
                matrix[row][3] = a[row][3] + b[row][3]
            }
            return { matrix, form: right.form === 2 ? 2 : 7 }
        }
        for (let row = 0; row < 3; row += 1) {
            for (let column = 0; column < 3; column += 1) {
                matrix[row][column] =
                    right.form === 2 ? a[row][column] : a[row][0] * b[0][column] + a[row][1] * b[1][column] + a[row][2] * b[2][column]
            }
            matrix[row][3] = a[row][3] + (a[row][0] * b[0][3] + a[row][1] * b[1][3] + a[row][2] * b[2][3])
        }
        return { matrix, form: 7 }
    }

    /**
     * Classifies an unrecorded rigid matrix for compatibility with callers supplying plain matrices.
     * Transferred STEP placements supply their construction form explicitly instead.
     * @param {number[][]} matrix Rigid affine transform.
     * @returns {0|2|7} Identity, translation, or compound form.
     */
    static inferPlacementForm(matrix) {
        const translation = matrix.slice(0, 3).every((row, axis) => row.slice(0, 3).every((value, column) => value === Number(axis === column)))
        return translation ? (matrix.slice(0, 3).every((row) => row[3] === 0) ? 0 : 2) : 7
    }

    /**
     * Composes a 3D transformation with its uniform scale kept separate from the orthogonal matrix.
     * @param {ShapePlacement} left Parent occurrence transform.
     * @param {ShapePlacement} right Child occurrence transform.
     * @returns {ShapePlacement} Compound transform retaining the orthogonal matrix and the combined uniform scale.
     */
    static #multiplyScaledPlacements(left, right) {
        const a = left.homogeneousRotation ?? left.matrix
        const b = right.homogeneousRotation ?? right.matrix
        const leftScale = left.uniformScale ?? 1
        const uniformScale = leftScale * (right.uniformScale ?? 1)
        const rotation = left.form === 2 ? b : right.form === 2 ? a : PlacementFrames.multiply3x3(a, b)
        const offset = [right.matrix[0][3], right.matrix[1][3], right.matrix[2][3]]
        const delta = left.form === 2 ? offset : PlacementFrames.multiplyMatrixVector3(a, offset)
        // The child's translation is in parent coordinates. Apply the parent's
        // rotation and scale to that offset before adding the parent's translation.
        const translation = delta.map((value, axis) => left.matrix[axis][3] + value * leftScale)
        const affine = rotation.slice(0, 3).map((row) => row.slice(0, 3).map((value) => value * uniformScale))
        return { matrix: PlacementFrames.matrix4FromFrame(translation, affine), form: 7, homogeneousRotation: rotation, uniformScale }
    }
}
