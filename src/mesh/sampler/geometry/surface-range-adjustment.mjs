/**
 * Applies parameter range update to a sampled interval.
 * Periodic support caps its length while retaining the first parameter;
 * nonperiodic support intersects an overlapping geometric interval.
 * @param {number[]} discrete Mutable sampled first/last parameters.
 * @param {number[]} geometric Natural support bounds.
 * @param {boolean} periodic Whether the underlying adaptor is periodic.
 * @returns {void}
 */
export function adjustSurfaceRange(discrete, geometric, periodic) {
    if (discrete[0] < geometric[0] || discrete[1] > geometric[1]) {
        if (periodic) {
            if (discrete[1] - discrete[0] > geometric[1] - geometric[0]) {
                discrete[1] = discrete[0] + geometric[1] - geometric[0]
            }
        } else if (discrete[0] < geometric[1] && discrete[1] > geometric[0]) {
            discrete[0] = Math.max(discrete[0], geometric[0])
            discrete[1] = Math.min(discrete[1], geometric[1])
        }
    }
}
