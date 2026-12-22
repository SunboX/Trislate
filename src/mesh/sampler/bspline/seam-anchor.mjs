/**
 * Chooses missing seam repair's nearest common endpoint, then its nearest endpoint fallback.
 * @param {unknown[]} rails Rails used by the operation.
 * @param {number} axis Axis used by the operation.
 * @param {unknown} first First operand in the calculation.
 * @param {number} period Period in the current parameter space.
 * @returns {unknown} Value produced by the current B-spline seam anchor.
 */
export function selectBsplineSeamAnchor(rails, axis, first, period) {
    let selected = first
    let found = 0
    const traversals = rails.map((rail) => {
        const parts = rail.reversed ? rail.parts.toReversed() : rail.parts
        return parts.map((part) => ({
            start: (rail.reversed ? part.samples.at(-1) : part.samples[0]).uv[axis],
            end: (rail.reversed ? part.samples[0] : part.samples.at(-1)).uv[axis]
        }))
    })
    for (let index = 0; index < traversals.length; index += 1) {
        for (const edge of traversals[index]) {
            const value = edge.end
            const candidate = value + adjustByPeriod(value, first, period)
            if (found === 2 && Math.abs(candidate) > Math.abs(selected)) {
                if (index === 0) {
                    continue
                }
                break
            }
            if (!found || (found === 1 && Math.abs(candidate) < Math.abs(selected))) {
                selected = candidate
                found = 1
            }
            if (index === 0) {
                for (const otherEdge of traversals[1]) {
                    const other = otherEdge.start
                    const adjusted = other + adjustByPeriod(other, candidate, period)
                    if (Math.abs(adjusted - candidate) < 1e-9 && (found !== 2 || Math.abs(candidate) < Math.abs(selected))) {
                        selected = candidate
                        found = 2
                    }
                }
            }
        }
    }
    if (selected < first || selected > first + period) {
        selected += adjustByPeriod(selected, first + 0.5 * period, period)
    }
    return selected
}

/**
 * Returns nearest periodic offset's integer translation.
 * @param {number} value Input value to evaluate or validate.
 * @param {number} target Target used by the operation.
 * @param {number} period Period in the current parameter space.
 * @returns {number} Value.
 */
function adjustByPeriod(value, target, period) {
    const difference = value - target
    if (Math.abs(difference) <= 0.5 * period) {
        return 0
    }
    return (difference > 0 ? -period : period) * Math.trunc(Math.abs(difference) / period + 0.5)
}
