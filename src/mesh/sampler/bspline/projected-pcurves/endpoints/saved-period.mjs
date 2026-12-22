const PERIOD = Math.PI * 2

/**
 * Finds the period containing the saved U coordinate of the preceding curve.
 * Only that period affects the first sample. Shifting by one period at a time
 * preserves the rounding of the projection walk.
 * @param {number} u Angular coordinate of the saved starting endpoint.
 * @returns {number} Lower limit of its period.
 */
export function resolveSavedPeriodStart(u) {
    let minimum = 0
    let maximum = PERIOD
    while (minimum > u) {
        minimum -= PERIOD
        maximum -= PERIOD
    }
    while (maximum < u) {
        minimum += PERIOD
        maximum += PERIOD
    }
    return minimum
}
