/** @import { Reflection, Factors } from './types.mjs' */

/**
 * Check every index so array holes are rejected too.
 * @param {number[]} values Candidate vector to inspect without modifying its entries.
 * @param {number} length Required number of entries.
 * @returns {boolean} True if every required index contains a finite number.
 */
function finiteVector(values, length) {
    if (!Array.isArray(values) || values.length !== length) {
        return false
    }
    for (let index = 0; index < length; index++) {
        if (!Number.isFinite(values[index])) {
            return false
        }
    }
    return true
}

/**
 * Move extreme magnitudes away from the limits of binary64 before squaring.
 * @param {number} magnitude Largest absolute entry of the input being scaled.
 * @param {number} minimum Smallest nonzero absolute entry, or Infinity if all entries vanish.
 * @returns {number} A power of two to multiply into the input, or one for zero and ordinary magnitudes.
 */
function workingScale(magnitude, minimum) {
    if (magnitude === 0 || (magnitude >= 2 ** -450 && magnitude <= 2 ** 450)) {
        return 1
    }
    // A downward shift must leave the smallest normal entry normal. Never shrink a
    // subnormal entry, even when another component is many orders of magnitude larger.
    const smallestShift = Math.min(0, -1022 - Math.floor(Math.log2(minimum)))
    const shift = Math.min(1023, -Math.floor(Math.log2(magnitude)))
    return 2 ** Math.max(smallestShift, shift)
}

/**
 * Compute a two-component norm without squaring the larger magnitude.
 * @param {number} x First component of a plane vector.
 * @param {number} y Second component of the same vector.
 * @returns {number} Euclidean length, including zero when both components vanish.
 */
function radius(x, y) {
    const larger = Math.max(Math.abs(x), Math.abs(y))
    if (larger === 0) {
        return 0
    }
    const ratio = Math.min(Math.abs(x), Math.abs(y)) / larger
    return larger * Math.sqrt(1 + ratio * ratio)
}

/**
 * Construct a Householder reflection of the active part of a column or row.
 * The reflected pivot has the opposite sign to avoid cancellation.
 * @param {number[]} vector Row or column whose active suffix is overwritten with the normalized reflection vector.
 * @param {number} start Index of the first active entry, including the pivot.
 * @returns {Reflection | null} Reflection data sharing the supplied vector, or null if the active suffix is all zero.
 */
function reflection(vector, start) {
    let scale = 0
    for (let index = start; index < vector.length; index++) {
        scale += Math.abs(vector[index])
    }
    if (scale === 0) {
        return null
    }
    let squared = 0
    for (let index = start; index < vector.length; index++) {
        vector[index] /= scale
        squared += vector[index] * vector[index]
    }
    const first = vector[start]
    const pivot = first < 0 ? Math.sqrt(squared) : -Math.sqrt(squared)
    vector[start] -= pivot
    return { vector, pivot, divisor: first * pivot - squared, scale }
}

/**
 * Apply the next left reflection to the unreduced columns.
 * @param {number[][]} rows Working matrix whose columns to the right of the pivot are updated in place.
 * @param {number} k Index of the diagonal pivot and first active row.
 * @param {Reflection} mirror Column reflection to apply from the left.
 * @returns {void} Updates the trailing columns in place.
 */
function reduceColumn(rows, k, { vector, divisor }) {
    for (let column = k + 1; column < rows[0].length; column++) {
        let product = 0
        for (let row = k; row < rows.length; row++) {
            product += vector[row] * rows[row][column]
        }
        const weight = product / divisor
        for (let row = k; row < rows.length; row++) {
            rows[row][column] += weight * vector[row]
        }
    }
}

/**
 * Apply the next right reflection to the unreduced rows.
 * @param {number[][]} rows Working matrix whose rows below the pivot are updated in place.
 * @param {number} k Index of the row being reduced to its diagonal and first upper entry.
 * @param {Reflection} mirror Row reflection to apply from the right.
 * @returns {void} Updates the trailing rows in place.
 */
function reduceRow(rows, k, { vector, divisor }) {
    const weights = vector.map((value) => value / divisor)
    for (let row = k + 1; row < rows.length; row++) {
        let product = 0
        for (let column = k + 1; column < vector.length; column++) {
            product += rows[row][column] * vector[column]
        }
        for (let column = k + 1; column < vector.length; column++) {
            rows[row][column] += product * weights[column]
        }
    }
}

/**
 * Build a thin orthogonal factor by applying stored reflections in reverse.
 * Each reflection starts at its own column in the identity matrix.
 * @param {(Reflection | null)[]} mirrors Ordered reflections, with null for identity steps. Their vectors are rescaled in place.
 * @param {number} height Number of rows in the orthogonal factor.
 * @param {boolean} fromRows True for the right factor built from row reflections, false for the left factor.
 * @returns {number[][]} New matrix with one orthonormal column per reflection step.
 */
function basis(mirrors, height, fromRows) {
    const width = mirrors.length
    const columns = Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => Number(row === column)))
    for (let k = width - 1; k >= 0; k--) {
        const mirror = mirrors[k]
        if (!mirror) {
            continue
        }
        const { vector, pivot, scale } = mirror
        const multiplier = scale < 2 ** -450 ? 1 : scale
        const length = pivot * multiplier
        const inverse = 1 / length
        for (let row = k; row < height; row++) {
            vector[row] *= multiplier
        }
        if (fromRows) {
            const weights = vector.map((value) => value / vector[k] / length)
            for (let column = k; column < width; column++) {
                let product = 0
                for (let row = k; row < height; row++) {
                    product += vector[row] * columns[row][column]
                }
                for (let row = k; row < height; row++) {
                    columns[row][column] += product * weights[row]
                }
            }
        } else {
            for (let column = k + 1; column < width; column++) {
                let product = 0
                for (let row = k + 1; row < height; row++) {
                    product += vector[row] * columns[row][column]
                }
                const weight = (product / vector[k]) * inverse
                for (let row = k; row < height; row++) {
                    columns[row][column] += weight * vector[row]
                }
            }
            for (let row = k; row < height; row++) {
                columns[row][k] += vector[row] * inverse
            }
        }
    }
    return columns
}

/**
 * Factor A as U B V^T, storing B[i-1,i] at upper[i] with upper[0] zero.
 * @param {number[][]} rows Private working matrix with at least as many rows as columns, overwritten during reduction.
 * @returns {Factors} Left and right bases plus the diagonal and upper diagonal of the reduced matrix.
 */
function bidiagonalize(rows) {
    const size = rows[0].length
    const diagonal = Array(size).fill(0)
    const upper = Array(size).fill(0)
    const columnMirrors = []
    const rowMirrors = [null]
    for (let k = 0; k < size; k++) {
        const column = reflection(
            rows.map((row) => row[k]),
            k
        )
        columnMirrors.push(column)
        if (column) {
            diagonal[k] = column.pivot * column.scale
            reduceColumn(rows, k, column)
        }
        if (k + 1 < size) {
            const row = reflection(rows[k], k + 1)
            rowMirrors.push(row)
            if (row) {
                upper[k + 1] = row.pivot * row.scale
                reduceRow(rows, k, row)
            }
        }
    }
    return {
        left: basis(columnMirrors, rows.length, false),
        right: basis(rowMirrors, size, true),
        diagonal,
        upper
    }
}

/**
 * Accumulate a plane rotation into an orthogonal basis.
 * @param {number[][]} matrix Orthogonal factor whose two selected columns are rotated in place.
 * @param {number} first Index of the first column in the rotation plane.
 * @param {number} second Index of the second column in the rotation plane.
 * @param {number} cosine Cosine of the rotation angle.
 * @param {number} sine Signed sine of the rotation angle.
 * @returns {void} Updates both columns in place.
 */
function rotate(matrix, first, second, cosine, sine) {
    for (const row of matrix) {
        const x = row[first]
        const y = row[second]
        row[first] = cosine * x + sine * y
        row[second] = cosine * y - sine * x
    }
}

/**
 * Clear the remainder of a row whose diagonal pivot has vanished.
 * @param {Factors} factors Decomposition whose left basis and bidiagonal entries are updated in place.
 * @param {number} start First affected column, immediately after the negligible diagonal pivot.
 * @param {number} end Last column of the active block, inclusive.
 * @param {number} norm Reference magnitude for deciding when the remaining entry is negligible.
 * @returns {void} Eliminates the upper entry and propagates the rotations through the left basis.
 */
function clearRow({ left, diagonal, upper }, start, end, norm) {
    let sine = 1
    let cosine = 0
    for (let k = start; k <= end; k++) {
        const entry = sine * upper[k]
        upper[k] *= cosine
        if (norm + Math.abs(entry) === norm) {
            break
        }
        const pivot = diagonal[k]
        diagonal[k] = radius(entry, pivot)
        const inverse = 1 / diagonal[k]
        cosine = pivot * inverse
        sine = -entry * inverse
        rotate(left, start - 1, k, cosine, sine)
    }
}

/**
 * Start an implicit QR step with the eigenvalue of the trailing 2x2
 * block of B^T B nearest to its last diagonal entry.
 * @param {Factors} factors Current decomposition, read without changing the bidiagonal entries.
 * @param {number} start First diagonal index of the active block.
 * @param {number} end Last diagonal index of the active block, at least one greater than the first.
 * @returns {number} Leading component of the shifted first rotation, scaled by the first pivot.
 */
function initialShift({ diagonal, upper }, start, end) {
    const first = diagonal[start]
    const previous = diagonal[end - 1]
    const last = diagonal[end]
    const precedingEdge = upper[end - 1]
    const edge = upper[end]
    const difference = (previous - last) * (previous + last) + (precedingEdge - edge) * (precedingEdge + edge)
    const ratio = difference / (2 * edge * previous)
    const offset = radius(ratio, 1)
    const divisor = ratio < 0 ? ratio - offset : ratio + offset
    return ((first - last) * (first + last) + edge * (previous / divisor - edge)) / first
}

/**
 * Chase the extra entry through B using alternating right and left rotations.
 * @param {Factors} factors Decomposition whose bases and bidiagonal entries are updated in place.
 * @param {number} start First diagonal index in the active block.
 * @param {number} end Last diagonal index in the active block, inclusive.
 * @returns {void} Completes one implicit shifted step in place.
 */
function qrStep(factors, start, end) {
    const { diagonal, upper, left, right } = factors
    let extra = initialShift(factors, start, end)
    let pivot = diagonal[start]
    let cosine = 1
    let sine = 1
    for (let k = start; k < end; k++) {
        const next = k + 1
        const edge = upper[next] * cosine
        const incoming = upper[next] * sine
        const length = radius(extra, incoming)
        upper[k] = length
        cosine = length === 0 ? 1 : extra / length
        sine = length === 0 ? 0 : incoming / length
        rotate(right, k, next, cosine, sine)

        const leading = pivot * cosine + edge * sine
        const trailing = edge * cosine - pivot * sine
        const lower = diagonal[next] * sine
        const remainder = diagonal[next] * cosine
        diagonal[k] = radius(leading, lower)
        if (diagonal[k] !== 0) {
            const inverse = 1 / diagonal[k]
            cosine = leading * inverse
            sine = lower * inverse
        }
        rotate(left, k, next, cosine, sine)
        extra = cosine * trailing + sine * remainder
        pivot = cosine * remainder - sine * trailing
    }
    upper[start] = 0
    upper[end] = extra
    diagonal[end] = pivot
}

/**
 * Split the bidiagonal matrix at negligible entries and deflate one value
 * at a time, keeping singular values nonnegative.
 * @param {Factors} factors Bidiagonal decomposition to update in place, including both orthogonal bases.
 * @returns {boolean} True on convergence, or false if a block exceeds the iteration limit and remains unfinished.
 */
function diagonalize(factors) {
    const { upper, diagonal, right } = factors
    let norm = 0
    for (let k = 0; k < diagonal.length; k++) {
        norm = Math.max(norm, Math.abs(diagonal[k]) + Math.abs(upper[k]))
    }
    for (let end = diagonal.length - 1; end >= 0; end--) {
        let iterations = 0
        while (true) {
            let start = end
            while (start > 0 && norm + Math.abs(upper[start]) !== norm) {
                if (norm + Math.abs(diagonal[start - 1]) === norm) {
                    clearRow(factors, start, end, norm)
                    break
                }
                start--
            }
            if (start === end) {
                if (diagonal[end] < 0) {
                    diagonal[end] = -diagonal[end]
                    for (const row of right) {
                        row[end] = -row[end]
                    }
                }
                break
            }
            if (++iterations > 100) {
                return false
            }
            qrStep(factors, start, end)
        }
    }
    return true
}

/**
 * Solve a finite dense system in the least-squares, minimum-norm sense.
 * Zero singular values and values strictly below the relative cutoff are omitted.
 * @param {number[][]} matrix Nonempty rectangular coefficient matrix, left unchanged.
 * @param {number[]} rhs One target value per input row, left unchanged.
 * @param {number} [epsilon=1e-6] Finite nonnegative cutoff relative to the largest singular value.
 * @returns {number[] | null} One coefficient per column, or null for invalid input, failed convergence or a nonfinite result.
 */
export function solveSvd(matrix, rhs, epsilon = 1e-6) {
    if (
        !Array.isArray(matrix) ||
        !Array.isArray(matrix[0]) ||
        !matrix[0].length ||
        !finiteVector(rhs, matrix.length) ||
        !Number.isFinite(epsilon) ||
        epsilon < 0
    ) {
        return null
    }
    const width = matrix[0].length
    let maximum = 0
    let minimum = Infinity
    let rhsMaximum = 0
    let rhsMinimum = Infinity
    for (let row = 0; row < matrix.length; row++) {
        if (!finiteVector(matrix[row], width)) {
            return null
        }
        for (const value of matrix[row]) {
            maximum = Math.max(maximum, Math.abs(value))
            if (value !== 0) {
                minimum = Math.min(minimum, Math.abs(value))
            }
        }
        rhsMaximum = Math.max(rhsMaximum, Math.abs(rhs[row]))
        if (rhs[row] !== 0) {
            rhsMinimum = Math.min(rhsMinimum, Math.abs(rhs[row]))
        }
    }
    const matrixScale = workingScale(maximum, minimum)
    const rhsScale = workingScale(rhsMaximum, rhsMinimum)
    const rows = matrix.map((row) => row.map((value) => value * matrixScale))
    const target = rhs.map((value) => value * rhsScale)
    while (rows.length < width) {
        rows.push(Array(width).fill(0))
        target.push(0)
    }
    const factors = bidiagonalize(rows)
    if (!diagonalize(factors)) {
        return null
    }
    const { left, right, diagonal } = factors
    const cutoff = epsilon * Math.max(...diagonal)
    const coefficients = diagonal.map((value, k) => {
        if (value === 0 || value < cutoff) {
            return 0
        }
        let projection = 0
        for (let row = 0; row < left.length; row++) {
            projection += left[row][k] * target[row]
        }
        return projection / value
    })
    // Cancel common powers of two before restoring the scale of a solution.
    // If the ratio itself is out of range, apply the two factors separately.
    const ratio = matrixScale / rhsScale
    const answer = right.map((row) => {
        let sum = 0
        for (let k = 0; k < width; k++) {
            sum += row[k] * coefficients[k]
        }
        if (ratio > 0 && Number.isFinite(ratio)) {
            return sum * ratio
        }
        return (sum * matrixScale) / rhsScale
    })
    return finiteVector(answer, width) ? answer : null
}
