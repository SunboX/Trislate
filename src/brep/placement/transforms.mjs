import { Vector3 } from './vector3-utils.mjs'
import { PlacementFrames } from '../../assembly/semantic-builder/shared-utils.mjs'

/** @import { ShapePlacement, PlacementMatrix } from './types.mjs' */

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

/**
 * Builds a similarity transform by placing the frame axes in rows,
 * applying the scale and inverting the representation operator. A reversed product-owned
 * relationship performs a second 3D transformation inversion, including its translation round trip.
 * @param {{axes: number[][], origin: number[], scale: number, reversed: boolean}} operator Transferred 3D coordinate frame and STEP scale.
 * @param {number} workingScale Working coordinates per document unit.
 * @returns {object} Compound transform, including its homogeneous matrix and uniform scale.
 */
export function cartesianOperatorPlacement(operator, workingScale) {
    let rotation = operator.axes
    let translation = PlacementFrames.multiplyMatrixVector3(rotation, operator.origin.map((value) => value * workingScale)).map((value) => -value)
    let scale = operator.scale
    for (let inversion = 0; inversion < (operator.reversed ? 2 : 1); inversion++) {
        scale = 1 / scale
        rotation = PlacementFrames.transpose3(rotation)
        translation = PlacementFrames.multiplyMatrixVector3(rotation, translation).map((value) => value * -scale)
    }
    const affine = scale === 1 ? rotation : rotation.map((row) => row.map((value) => value * scale))
    return { matrix: PlacementFrames.matrix4FromFrame(translation, affine), form: 7, ...(scale === 1 ? {} : { homogeneousRotation: rotation, uniformScale: scale }) }
}

/**
 * Shape tests and helpers for coordinate arrays on hot transfer and validation paths.
 *
 * For a plain `Array` whose slots are all present, `map` and `reduce` visit the indices in order
 * and `map` creates a plain `Array`. Writing out the two or three components with the same binary64
 * operations is then exactly equivalent while avoiding per-call callbacks. Every other shape keeps
 * the original array method so lengths, missing slots and species-specific results are unchanged.
 */
export class PlainCoordinates {
    /**
     * Tests whether `values` is a plain array with exactly three present slots.
     * @param {unknown} values Candidate 3D coordinate array.
     * @returns {boolean} Whether a three-component literal is exactly equivalent to `values.map`.
     */
    static isTriple(values) {
        return Array.isArray(values) && values.constructor === Array && values.length === 3 && 0 in values && 1 in values && 2 in values
    }

    /**
     * Multiplies each present coordinate by a length factor, in index order. The result equals
     * `values.map((value) => value * factor)`, including its length, missing slots and array type.
     * @param {number[]} values Source coordinates or parameters.
     * @param {number} factor Working units per source unit.
     * @returns {number[]} New scaled array.
     */
    static scale(values, factor) {
        if (!Array.isArray(values) || values.constructor !== Array) {
            // Typed arrays and Array subclasses keep their species-specific map result.
            return values.map((value) => value * factor)
        }
        const length = values.length
        if (length === 3 && 0 in values && 1 in values && 2 in values) {
            return [values[0] * factor, values[1] * factor, values[2] * factor]
        }
        if (length === 2 && 0 in values && 1 in values) {
            return [values[0] * factor, values[1] * factor]
        }
        const result = new Array(length)
        for (let index = 0; index < length; index += 1) {
            if (index in values) {
                result[index] = values[index] * factor
            }
        }
        return result
    }
}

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
