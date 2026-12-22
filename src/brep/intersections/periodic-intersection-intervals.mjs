/** Places interval endpoints within a periodic intersection domain. */
export class PeriodicIntersection {
    /**
     * Constructs a periodic interval in its stored parameter range.
     * @param {number} lower Lower used by the operation.
     * @param {number} upper Upper used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static interval(lower, upper) {
        if (upper - lower < period) {
            while (lower > period) {
                lower -= period
            }
            while (lower < 0) {
                lower += period
            }
            while (upper < lower) {
                upper += period
            }
            while (upper >= lower + period) {
                upper -= period
            }
        }
        return [lower, upper]
    }

    /**
     * Preserves the short geometric arc between the endpoints of two distinct circles.
     * @param {number} lower Lower used by the operation.
     * @param {number} upper Upper used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static shortInterval(lower, upper) {
        const range = PeriodicIntersection.interval(lower, upper)
        if (Math.abs(range[1] - range[0]) <= Math.PI) {
            return range
        }
        const result = [range[1], range[0] + period]
        if (result[0] > period) {
            result[0] -= period
            result[1] -= period
        }
        return result
    }

    /**
     * Builds the canonical open-at-a-full-turn domain while retaining any trimmed interval length.
     * @param {[number, number]} domain Current angular interval before adjusting intersections to the circle domain.
     * @returns {[number, number]} Increasing angular search interval, with a complete turn fitted to the period when necessary.
     */
    static circleIntersectionDomain([lower, upper]) {
        let length = upper - lower
        if (length >= period) {
            length = openPeriod
        }
        while (lower >= period) {
            lower -= period
        }
        while (lower < 0) {
            lower += period
        }
        return [lower, lower + length]
    }

    /**
     * Orders both intersections, including the alternate parameter at the seam.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @param {unknown[]} interval Interval used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static intersect(domain, interval) {
        if (Math.abs(domain[1] - domain[0]) >= period) {
            return [PeriodicIntersection.interval(...interval)]
        }
        if (Math.abs(interval[1] - interval[0]) >= period) {
            return [PeriodicIntersection.interval(...domain)]
        }
        let [lower, upper] = interval
        while (lower <= domain[0] && upper <= domain[0]) {
            lower += period
            upper += period
        }
        while (lower >= domain[1] && upper >= domain[1]) {
            lower -= period
            upper -= period
        }
        const result = []
        appendClipped(lower, upper)
        let otherLower = lower + period
        let otherUpper = upper + period
        if (otherLower > domain[1]) {
            otherLower = lower - period
            otherUpper = upper - period
        }
        appendClipped(otherLower, otherUpper)
        return result

        /**
         * Intersects a specific periodic representative while preserving equality and signed-zero selection.
         * @param {unknown} low Low used by the operation.
         * @param {unknown} high High used by the operation.
         * @returns {void}
         */
        function appendClipped(low, high) {
            if (high < domain[0] || low > domain[1]) {
                return
            }
            result.push(PeriodicIntersection.interval(low > domain[0] ? low : domain[0], high < domain[1] ? high : domain[1]))
        }
    }

    /**
     * Moves a phase to the representative used by circle parameter wrapping.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @returns {number} Value produced by the current on circle domain.
     */
    static normalizeOnCircleDomain(parameter, range) {
        while (parameter < range[0]) {
            parameter += period
        }
        while (parameter > range[1]) {
            parameter -= period
        }
        return parameter
    }
}

const period = Math.PI * 2
// The binary64 predecessor used by curve intersection for the open upper end of a full revolution.
const openPeriod = period - 4 * Number.EPSILON
