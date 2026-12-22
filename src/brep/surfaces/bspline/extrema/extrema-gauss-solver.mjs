// Synchronous LU work storage of solveTwoByTwoGauss. The solver calls no callback and never
// re-enters, every slot is written before it is read, and nothing of it is returned.
const luFirstRow = [0, 0]
const luSecondRow = [0, 0]
const luRows = [luFirstRow, luSecondRow]
const luRowScale = [0, 0]
const luIndexes = [0, 0]

/**
 * Solves a two-by-two system with the scaled-pivot LU statement order.
 * The decomposition runs in module-owned work storage; the inputs are only read.
 *
 * @param {number[][]} matrix Two-by-two coefficient matrix, row by row. Not modified or retained.
 * @param {number[]} rightHandSide Two-component right-hand side. Not modified or retained.
 * @returns {number[]|null} Newly allocated solution owned by the caller, or null for a singular pivot.
 * @private
 */
export function solveTwoByTwoGauss(matrix, rightHandSide) {
    const firstRow = matrix[0]
    const secondRow = matrix[1]
    if (firstRow.length !== 2 || secondRow.length !== 2) {
        return solveCopiedTwoByTwoGauss([firstRow.slice(), secondRow.slice()], [0, 0], [0, 0], rightHandSide)
    }
    // The pivoting below swaps the two row slots, so both are rebound on every call.
    luFirstRow[0] = firstRow[0]
    luFirstRow[1] = firstRow[1]
    luSecondRow[0] = secondRow[0]
    luSecondRow[1] = secondRow[1]
    luRows[0] = luFirstRow
    luRows[1] = luSecondRow
    return solveCopiedTwoByTwoGauss(luRows, luRowScale, luIndexes, rightHandSide)
}

/**
 * Runs the scaled-pivot LU decomposition and the two substitutions on a private matrix copy.
 *
 * @param {number[][]} lu Private copy of the coefficient rows; decomposed and row-swapped in place.
 * @param {number[]} rowScale Two-slot work array; receives the implicit row scales.
 * @param {number[]} indexes Two-slot work array; receives the pivot row per column.
 * @param {number[]} rightHandSide Two-component right-hand side. Not modified.
 * @returns {number[]|null} Newly allocated solution, or null for a singular pivot.
 */
function solveCopiedTwoByTwoGauss(lu, rowScale, indexes, rightHandSide) {
    rowScale[0] = 1 / Math.max(Math.abs(lu[0][0]), Math.abs(lu[0][1]))
    rowScale[1] = 1 / Math.max(Math.abs(lu[1][0]), Math.abs(lu[1][1]))
    if (!Number.isFinite(rowScale[0]) || !Number.isFinite(rowScale[1])) {
        return null
    }

    indexes[0] = 0
    indexes[1] = 0
    for (let column = 0; column < 2; column += 1) {
        for (let row = 0; row < column; row += 1) {
            let sum = lu[row][column]
            for (let inner = 0; inner < row; inner += 1) {
                sum -= lu[row][inner] * lu[inner][column]
            }
            lu[row][column] = sum
        }

        let largest = 0
        let pivotRow = column
        for (let row = column; row < 2; row += 1) {
            let sum = lu[row][column]
            for (let inner = 0; inner < column; inner += 1) {
                sum -= lu[row][inner] * lu[inner][column]
            }
            lu[row][column] = sum
            const scaled = rowScale[row] * Math.abs(sum)
            if (scaled < largest) {
                continue
            }
            largest = scaled
            pivotRow = row
        }
        if (column !== pivotRow) {
            const row = lu[pivotRow]
            lu[pivotRow] = lu[column]
            lu[column] = row
            rowScale[pivotRow] = rowScale[column]
        }
        indexes[column] = pivotRow
        if (Math.abs(lu[column][column]) <= 1e-9) {
            return null
        }
        if (column !== 1) {
            const inversePivot = 1 / lu[column][column]
            lu[1][column] *= inversePivot
        }
    }

    const solution = rightHandSide.slice()
    let firstNonzero = 0
    for (let row = 0; row < 2; row += 1) {
        const pivotRow = indexes[row]
        let sum = solution[pivotRow]
        solution[pivotRow] = solution[row]
        if (firstNonzero !== 0) {
            for (let column = firstNonzero - 1; column < row; column += 1) {
                sum -= lu[row][column] * solution[column]
            }
        } else if (sum !== 0) {
            firstNonzero = row + 1
        }
        solution[row] = sum
    }
    for (let row = 1; row >= 0; row -= 1) {
        let sum = solution[row]
        for (let column = row + 1; column < 2; column += 1) {
            sum -= lu[row][column] * solution[column]
        }
        solution[row] = sum / lu[row][row]
    }
    return solution
}
