import { findCurveExtremaRoots } from '../planar/geometry/bspline-bounds.mjs'

/**
 * Locates sampled near-zero intervals and isolated roots.
 * Consecutive near-zero samples delimit intervals; the boundary solves target
 * both signed null tolerances, preserving the choice of first and last solutions.
 * @param {Function} evaluate Implicit distance and derivative evaluator.
 * @param {number[]} parameters function sample grid parameter lattice.
 * @param {number} parameterTolerance parameter tolerance.
 * @param {number} functionTolerance function tolerance.
 * @param {number} nullTolerance zero threshold.
 * @param {Function} [evaluateValue] Independent implicit curve residual scalar evaluation.
 * @returns {{roots: number[], intervals: number[][]}|null} The solver solutions or failed boundary solve.
 */
export function findLineFunctionAllRoots(
    evaluate,
    parameters,
    parameterTolerance,
    functionTolerance,
    nullTolerance,
    evaluateValue = (parameter) => evaluate(parameter).residual
) {
    const first = parameters[0],
        last = parameters.at(-1),
        count = parameters.length
    /**
     * Searches for scalar roots with an independent offset K.
     * @param {number} lower Lower used by the operation.
     * @param {number} upper Upper used by the operation.
     * @param {number} samples Samples used by the operation.
     * @param {number} [offset=0] Offset used by the operation.
     * @returns {number[]} Value.
     */
    function solve(lower, upper, samples, offset = 0) {
        return findCurveExtremaRoots(
            (parameter) => {
                const state = evaluate(parameter)
                return { value: state.residual - offset, derivative: state.derivative }
            },
            lower,
            upper,
            samples,
            parameterTolerance,
            (parameter) => evaluateValue(parameter) - offset,
            functionTolerance
        ).sort((a, b) => a - b)
    }
    let value = evaluateValue(first)
    let previousNull = Math.abs(value) <= nullTolerance
    let saved = previousNull ? 0 : value
    let inside = false,
        startsAtFirst = false,
        endsAtLast = false,
        start = 0
    const intervals = []
    for (let index = 1; index < count; index += 1) {
        value = evaluateValue(parameters[index])
        const isNull = Math.abs(value) <= nullTolerance
        if (!isNull) {
            saved = value
        }
        if (inside && !isNull) {
            inside = false
            const offset = value > 0 ? nullTolerance : -nullTolerance
            const primary = solve(parameters[index - 1], parameters[index], 10, offset)
            if (!primary.length) {
                return null
            }
            const alternate = solve(parameters[index - 1], parameters[index], 10, -offset)
            const end = alternate.length && alternate[0] < primary[0] ? alternate[0] : primary[0]
            intervals.push([start, end])
        } else if (!inside && previousNull && isNull) {
            inside = true
            if (index === 1) {
                start = first
                evaluateValue(start)
                startsAtFirst = true
            } else {
                const offset = saved > 0 ? nullTolerance : -nullTolerance
                const primary = solve(parameters[index - 2], parameters[index - 1], 10, offset)
                if (!primary.length) {
                    return null
                }
                const alternate = solve(parameters[index - 2], parameters[index - 1], 10, -offset)
                start = alternate.length && alternate.at(-1) > primary.at(-1) ? alternate.at(-1) : primary.at(-1)
            }
        }
        previousNull = isNull
    }
    if (inside) {
        intervals.push([start, last])
        evaluateValue(last)
        endsAtLast = true
    }
    if (!intervals.length) {
        return { roots: solve(first, last, count), intervals }
    }
    const roots = []
    /**
     * Uses at least three samples to find isolated roots between near-zero intervals.
     * @param {number} lower Lower used by the operation.
     * @param {number} upper Upper used by the operation.
     * @returns {void}
     */
    function search(lower, upper) {
        const samples = Math.max(3, Math.trunc(Math.abs((upper - lower) / (last - first)) * count))
        roots.push(...solve(lower, upper, samples))
    }
    if (!startsAtFirst) {
        search(first, intervals[0][0])
    }
    for (let index = 1; index < intervals.length; index += 1) {
        search(intervals[index - 1][1], intervals[index][0])
    }
    if (!endsAtLast) {
        search(intervals.at(-1)[1], last)
    }
    return { roots, intervals }
}
