/**
 * Builds the full C1 intervals exposed by the stored spline adaptor.
 *
 * Split the curve into C1 intervals at every interior knot whose
 * multiplicity reaches the degree. Distinct knots keep their first-occurrence order
 * and a negative zero knot is reported as positive zero, as a Set of the knots stores it.
 *
 * @param {{type?: string, knotVector?: number[], domain?: number[], degree?: number}|null|undefined} curve Untrimmed curve adaptor.
 * @param {number[]} range Requested intersection domain.
 * @returns {number[][]} New list of full adaptor [start, end] C1 intervals; without usable spline metadata, a new one-element list holding `range` itself.
 */
export function bsplineC1Intervals(curve, range) {
    if (
        curve?.type !== 'bspline_curve' ||
        !Array.isArray(curve.knotVector) ||
        !Array.isArray(curve.domain) ||
        !Number.isInteger(curve.degree)
    ) {
        return [range]
    }
    const knots = curve.knotVector
    const lower = curve.domain[0]
    const upper = curve.domain[1]
    const degree = curve.degree
    const count = knots.length
    const boundaries = [lower]
    if (isNondecreasingNumberList(knots)) {
        // Equal knots of a sorted vector are adjacent, so each run is one distinct
        // knot and its length is the multiplicity counted over the whole vector.
        let start = 0
        while (start < count) {
            const knot = knots[start]
            let end = start + 1
            while (end < count && knots[end] === knot) {
                end += 1
            }
            if (knot > lower && knot < upper && end - start >= degree) {
                // Adding zero maps -0 to +0 and leaves every other value unchanged.
                boundaries.push(knot + 0)
            }
            start = end
        }
    } else {
        // Unsorted, sparse or non-finite-ordered input: a Set yields each distinct knot once in first-occurrence order.
        for (const knot of new Set(knots)) {
            if (knot > lower && knot < upper && knotMultiplicity(knots, knot) >= degree) {
                boundaries.push(knot)
            }
        }
    }
    boundaries.push(upper)
    const intervals = []
    for (let index = 1; index < boundaries.length; index += 1) {
        intervals.push([boundaries[index - 1], boundaries[index]])
    }
    return intervals
}

/**
 * Tests whether every entry is a number that is not smaller than its predecessor.
 * NaN, holes and non-number entries fail the test, so runs of strictly equal values are contiguous when it passes.
 * @param {unknown[]} values Knot vector as stored on the curve descriptor.
 * @returns {boolean} Whether the list is a nondecreasing sequence of numbers; true for an empty list.
 */
function isNondecreasingNumberList(values) {
    let previous = -Infinity
    for (let index = 0; index < values.length; index += 1) {
        const value = values[index]
        if (typeof value !== 'number' || !(value >= previous)) {
            return false
        }
        previous = value
    }
    return true
}

/**
 * Counts the entries strictly equal to one knot without building a filtered copy.
 * @param {unknown[]} values Knot vector as stored on the curve descriptor.
 * @param {unknown} knot Distinct knot value taken from the same vector.
 * @returns {number} Number of entries for which `value === knot`.
 */
function knotMultiplicity(values, knot) {
    let multiplicity = 0
    for (let index = 0; index < values.length; index += 1) {
        if (values[index] === knot) {
            multiplicity += 1
        }
    }
    return multiplicity
}
