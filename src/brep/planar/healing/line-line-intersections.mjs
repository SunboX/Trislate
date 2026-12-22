import { boundedLineResults } from '../../intersections/bounded-line-results.mjs'

/**
 * Intersects bounded lines during wire repair.
 * The tool supplies 1e-10 endpoint tolerances; the intersector independently
 * raises its geometric tolerance to parameter tolerance.
 * @param {object} first First projected line.
 * @param {number[]} firstRange First increasing parameter interval.
 * @param {object} second Second projected line.
 * @param {number[]} secondRange Second increasing parameter interval.
 * @returns {{points: number[][], segments: number[][]}} Intersection parameters.
 */
export function intersectPlanarLines(first, firstRange, second, secondRange) {
    const result = intersectPlanarLineResult(first, firstRange, second, secondRange)
    if (!result) {
        return { points: [], segments: [] }
    }
    if (result.kind === 'point') {
        return { points: [[result.u1, result.u2, result.pos1, result.pos2]], segments: [] }
    }
    return { points: [], segments: [[result.u1, result.last.u1, result.u2, result.last.u2]] }
}

/**
 * Returns the bounded line result with endpoint transition positions.
 * @param {object} first First projected line.
 * @param {number[]} firstRange First increasing parameter interval.
 * @param {object} second Second projected line.
 * @param {number[]} secondRange Second increasing parameter interval.
 * @returns {object|null} Point or bounded segment, or null when disjoint.
 */
export function intersectPlanarLineResult(first, firstRange, second, secondRange) {
    const [dx, dy] = second.direction,
        [firstParameter, lastParameter] = secondRange
    const result = boundedLineResults(
        first.origin,
        { dx: first.direction[0], dy: first.direction[1], first: firstRange[0], last: firstRange[1] },
        {
            origin: second.origin,
            dx,
            dy,
            first: firstParameter,
            last: lastParameter,
            start: [second.origin[0] + firstParameter * dx, second.origin[1] + firstParameter * dy],
            end: [second.origin[0] + lastParameter * dx, second.origin[1] + lastParameter * dy]
        },
        1e-10,
        1e-10
    )
    return result
}
