import { solveTwoByTwoGauss } from '../../../src/brep/surfaces/bspline/extrema/extrema-function-set-root.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

/**
 * Reference scaled-pivot LU solve that copies its inputs into fresh arrays on every call.
 * @param {number[][]} matrix Two-by-two coefficient matrix.
 * @param {number[]} rightHandSide Two-component right-hand side.
 * @returns {number[]|null} Solution or null for a reference-singular pivot.
 */
function solveWithFreshStorage(matrix, rightHandSide) {
    const lu = [matrix[0].slice(), matrix[1].slice()]
    const rowScale = [1 / Math.max(Math.abs(lu[0][0]), Math.abs(lu[0][1])), 1 / Math.max(Math.abs(lu[1][0]), Math.abs(lu[1][1]))]
    if (!Number.isFinite(rowScale[0]) || !Number.isFinite(rowScale[1])) {
        return null
    }
    const indexes = [0, 0]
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

/**
 * Creates a deterministic generator of doubles in [0, 1).
 * @param {number} seed Initial 32-bit state.
 * @returns {() => number} Generator advancing one mulberry32 step per call.
 */
function createRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let mixed = state
        mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * Asserts that two solver results agree bit for bit, including signed zeros and NaN.
 * @param {number[]|null} actual Result of the solver under test.
 * @param {number[]|null} expected Result of the reference solver.
 * @param {string} label Case description for the failure message.
 * @returns {void}
 */
function assertSameSolution(actual, expected, label) {
    if (expected === null) {
        assert.equal(actual, null, label)
        return
    }
    assert.ok(actual !== null, label)
    assert.equal(Object.prototype.toString.call(actual), Object.prototype.toString.call(expected), label)
    assert.equal(actual.length, expected.length, label)
    for (let index = 0; index < expected.length; index += 1) {
        assert.ok(Object.is(actual[index], expected[index]), `${label} component ${index}: ${actual[index]} vs ${expected[index]}`)
    }
}

const specialValues = [0, -0, 1, -1, 1e-9, -1e-9, 9e-10, 1e-10, 1e-300, 1e300, 5e-324, Infinity, -Infinity, NaN, 3, 0.5, 1e-9 + 1e-24]

test('two-by-two Gauss with shared work storage matches a fresh-storage solve bit for bit', () => {
    const random = createRandom(20261203)
    const cases = []
    for (let index = 0; index < 4000; index += 1) {
        const scale = 10 ** Math.floor(random() * 24 - 12)
        cases.push([
            [
                [(random() - 0.5) * scale, (random() - 0.5) * scale],
                [(random() - 0.5) * scale, (random() - 0.5) * scale]
            ],
            [(random() - 0.5) * scale, (random() - 0.5) * scale]
        ])
    }
    for (let index = 0; index < 4000; index += 1) {
        /**
         * Draws one entry, favouring boundary values of the pivot and scale tests.
         * @returns {number} Special or uniformly random entry.
         */
        const pick = () => (random() < 0.7 ? specialValues[Math.floor(random() * specialValues.length)] : random() - 0.5)
        cases.push([
            [
                [pick(), pick()],
                [pick(), pick()]
            ],
            [pick(), pick()]
        ])
    }
    // Rank-deficient and row-swapping systems.
    cases.push(
        [
            [
                [1, 2],
                [2, 4]
            ],
            [1, 2]
        ],
        [
            [
                [0, 1],
                [1, 0]
            ],
            [3, 4]
        ],
        [
            [
                [1e-12, 1],
                [1, 1]
            ],
            [1, 2]
        ],
        [
            [
                [0, 0],
                [0, 0]
            ],
            [0, 0]
        ]
    )
    for (const [matrix, rightHandSide] of cases) {
        const matrixBefore = [matrix[0].slice(), matrix[1].slice()]
        const rightHandSideBefore = rightHandSide.slice()
        const expected = solveWithFreshStorage(matrix, rightHandSide)
        const actual = solveTwoByTwoGauss(matrix, rightHandSide)
        const label = JSON.stringify({
            matrix: matrix.map((row) => row.map(String)),
            rightHandSide: rightHandSide.map(String)
        })
        assertSameSolution(actual, expected, label)
        // Inputs stay untouched and the result never aliases them.
        for (let row = 0; row < 2; row += 1) {
            for (let column = 0; column < 2; column += 1) {
                assert.ok(Object.is(matrix[row][column], matrixBefore[row][column]), label)
            }
            assert.ok(Object.is(rightHandSide[row], rightHandSideBefore[row]), label)
        }
        assert.notEqual(actual, rightHandSide)
    }
})

test('two-by-two Gauss results stay independent across later calls', () => {
    const first = solveTwoByTwoGauss(
        [
            [2, 1],
            [1, 3]
        ],
        [3, 5]
    )
    const firstCopy = first.slice()
    // A pivot swap, a singular system and a non-finite system reuse and reorder the work rows.
    const second = solveTwoByTwoGauss(
        [
            [1e-3, 1],
            [4, 1]
        ],
        [1, 2]
    )
    assert.equal(
        solveTwoByTwoGauss(
            [
                [1, 2],
                [2, 4]
            ],
            [1, 1]
        ),
        null
    )
    assert.equal(
        solveTwoByTwoGauss(
            [
                [0, 0],
                [1, 1]
            ],
            [1, 1]
        ),
        null
    )
    const third = solveTwoByTwoGauss(
        [
            [2, 1],
            [1, 3]
        ],
        [3, 5]
    )
    assert.notEqual(first, second)
    assert.notEqual(first, third)
    assert.deepEqual(first, firstCopy)
    assert.deepEqual(third, firstCopy)
    assertSameSolution(
        second,
        solveWithFreshStorage(
            [
                [1e-3, 1],
                [4, 1]
            ],
            [1, 2]
        ),
        'pivot swap after a previous call'
    )
})

test('two-by-two Gauss keeps its copying behaviour for typed and oversized rows', () => {
    const typed = [new Float64Array([4, -2]), new Float64Array([1, 7])]
    assertSameSolution(solveTwoByTwoGauss(typed, [1, 2]), solveWithFreshStorage(typed, [1, 2]), 'typed rows')
    const typedRightHandSide = new Float64Array([1, 2])
    assertSameSolution(
        solveTwoByTwoGauss(
            [
                [4, -2],
                [1, 7]
            ],
            typedRightHandSide
        ),
        solveWithFreshStorage(
            [
                [4, -2],
                [1, 7]
            ],
            typedRightHandSide
        ),
        'typed right-hand side'
    )
    const wide = [
        [4, -2, 9],
        [1, 7, 9]
    ]
    assertSameSolution(solveTwoByTwoGauss(wide, [1, 2]), solveWithFreshStorage(wide, [1, 2]), 'three-column rows')
    const short = [[4], [1, 7]]
    assertSameSolution(solveTwoByTwoGauss(short, [1, 2]), solveWithFreshStorage(short, [1, 2]), 'short first row')
    // After the fallbacks the shared storage still solves ordinary systems exactly.
    assertSameSolution(
        solveTwoByTwoGauss(
            [
                [0, 1],
                [1, 0]
            ],
            [3, 4]
        ),
        solveWithFreshStorage(
            [
                [0, 1],
                [1, 0]
            ],
            [3, 4]
        ),
        'swap after fallback'
    )
})
