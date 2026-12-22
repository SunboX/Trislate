/**
 * Wraps a periodic STEP trim before constructing its edge. Place the start in the basis
 * period and the end within one revolution of that start. Coincident parameters at
 * the seam delimit a full period.
 * @param {[number, number]} range Input first and last parameters.
 * @param {[number, number]} domain Natural periodic basis interval.
 * @param {number} [precision=1e-9] Seam tolerance in parameter units.
 * @returns {[number, number]} Increasing trim whose start lies in the basis period.
 */
export function adjustPeriodicParameterRange([first, last], [lower, upper], precision = 1e-9) {
    const period = upper - lower
    if (!Number.isFinite(lower) || !Number.isFinite(upper) || !(period > Number.EPSILON * Math.abs(upper))) {
        return [lower, upper]
    }
    // Choose the equivalent start at the lower seam when it falls within
    // tolerance of the upper seam. The end is adjusted relative to this start.
    first -= Math.floor((first - lower) / period) * period
    if (upper - first < precision) {
        first -= period
    }
    last -= Math.floor((last - first) / period) * period
    if (last - first < precision) {
        last += period
    }
    return [first, last]
}
