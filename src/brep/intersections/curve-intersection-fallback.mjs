import { BsplineKnotInsertion } from '../curves/bspline-knot-insertion.mjs'

// Parameter tolerance and maximum number of chord subdivisions.
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9
const MAX_SEARCH_COUNT = 16

/**
 * Searches the bounded chord intervals for an intersection.
 * @param {object} first First parametric curve adaptor.
 * @param {number[]} firstRange Original first polygon segment.
 * @param {object} second Second parametric curve adaptor.
 * @param {number[]} secondRange Original second polygon segment.
 * @param {number} tolerance Intersection tolerance.
 * @param {number[]} initial Solver's last root.
 * @param {number} distance Separation at the last root.
 * @returns {number[]} Best parameter pair, including the initial pair when unchanged.
 */
export function findIntersectionFallback(first, firstRange, second, secondRange, tolerance, initial, distance) {
    const state = { count: 0, distance, parameters: initial }
    search(first, firstRange[0], firstRange[1], second, secondRange[0], secondRange[1], tolerance, state)
    return state.parameters
}

/**
 * Searches one pair of polygon spans in traversal order and retains the closest chord samples.
 * @param {object} first First operand with `value`.
 * @param {number} firstStart First start used by the operation.
 * @param {number} firstEnd First end used by the operation.
 * @param {object} second Second operand with `value`.
 * @param {number} secondStart Second start used by the operation.
 * @param {number} secondEnd Second end used by the operation.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @param {{ count: number, distance: number, parameters: number[] }} state Working state shared by this operation.
 * @returns {void} Updates the supplied state.
 */
function search(first, firstStart, firstEnd, second, secondStart, secondEnd, tolerance, state) {
    state.count += 1
    const firstTolerance = Math.max(100 * BsplineKnotInsertion.knotComparisonEpsilon(Math.max(Math.abs(firstStart), Math.abs(firstEnd))), PARAMETRIC_COINCIDENCE_TOLERANCE)
    const secondTolerance = Math.max(100 * BsplineKnotInsertion.knotComparisonEpsilon(Math.max(Math.abs(secondStart), Math.abs(secondEnd))), PARAMETRIC_COINCIDENCE_TOLERANCE)
    const firstA = first.value(firstStart)
    const firstB = first.value(firstEnd)
    const secondA = second.value(secondStart)
    const secondB = second.value(secondEnd)
    const gap = tolerance + tolerance
    for (let axis = 0; axis < 2; axis += 1) {
        if (
            Math.min(firstA[axis], firstB[axis]) - Math.max(secondA[axis], secondB[axis]) > gap ||
            Math.min(secondA[axis], secondB[axis]) - Math.max(firstA[axis], firstB[axis]) > gap
        ) {
            state.count -= 1
            return
        }
    }
    const toleranceSquared = tolerance * tolerance
    const firstSmall = firstEnd - firstStart <= firstTolerance || squaredDistance(firstA, firstB) / 4 <= toleranceSquared
    const secondSmall = secondEnd - secondStart <= secondTolerance || squaredDistance(secondA, secondB) / 4 <= toleranceSquared
    if ((firstSmall && secondSmall) || state.count > MAX_SEARCH_COUNT) {
        const firstPoints = [firstA, [(firstA[0] + firstB[0]) / 2, (firstA[1] + firstB[1]) / 2], firstB]
        const secondPoints = [secondA, [(secondA[0] + secondB[0]) / 2, (secondA[1] + secondB[1]) / 2], secondB]
        let squared = Number.MAX_VALUE
        let firstIndex = -1
        let secondIndex = -1
        for (let i = 0; i < 3; i += 1) {
            for (let j = 0; j < 3; j += 1) {
                const candidate = squaredDistance(firstPoints[i], secondPoints[j])
                if (candidate < squared) {
                    squared = candidate
                    firstIndex = i
                    secondIndex = j
                }
            }
        }
        const candidate = Math.sqrt(squared)
        if (state.distance > candidate) {
            state.distance = candidate
            state.parameters = [
                firstIndex === 0 ? firstStart : firstIndex === 1 ? (firstStart + firstEnd) / 2 : firstEnd,
                secondIndex === 0 ? secondStart : secondIndex === 1 ? (secondStart + secondEnd) / 2 : secondEnd
            ]
        }
        state.count -= 1
        return
    }
    // The solver leaves the shared counter incremented on subdivided calls; only
    // rejected and terminal branches decrement it before returning.
    if (firstSmall) {
        const middle = (secondEnd + secondStart) / 2
        search(first, firstStart, firstEnd, second, secondStart, middle, tolerance, state)
        search(first, firstStart, firstEnd, second, middle, secondEnd, tolerance, state)
    } else if (secondSmall) {
        const middle = (firstEnd + firstStart) / 2
        search(first, firstStart, middle, second, secondStart, secondEnd, tolerance, state)
        search(first, middle, firstEnd, second, secondStart, secondEnd, tolerance, state)
    } else {
        const firstMiddle = (firstEnd + firstStart) / 2
        const secondMiddle = (secondEnd + secondStart) / 2
        search(first, firstStart, firstMiddle, second, secondStart, secondMiddle, tolerance, state)
        search(first, firstStart, firstMiddle, second, secondMiddle, secondEnd, tolerance, state)
        search(first, firstMiddle, firstEnd, second, secondStart, secondMiddle, tolerance, state)
        search(first, firstMiddle, firstEnd, second, secondMiddle, secondEnd, tolerance, state)
    }
}

/**
 * Computes squared 2D distance in component order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function squaredDistance(first, second) {
    const x = first[0] - second[0]
    const y = first[1] - second[1]
    return x * x + y * y
}
