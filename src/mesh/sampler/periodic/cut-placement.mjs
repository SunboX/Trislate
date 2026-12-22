/** Places pcurves on the periodic grid used by wire splitting along a line. */
export class PeriodicCutPlacement {
    /**
     * Translates the lower U extent into the period immediately preceding the cutting line.
     * Periodic range normalization uses the width computed from the grid endpoints.
     * @param {number} minimum Least U coordinate of the pcurve.
     * @param {number} seam U coordinate of the cutting line.
     * @param {number} period Difference of the two prepared grid joints.
     * @returns {number} U translation applied to every coefficient before intersection.
     */
    static shift(minimum, seam, period) {
        const lower = seam - period
        const width = seam - lower
        const difference = minimum - 0.5 * (lower + seam)
        const distance = Math.abs(difference)
        return distance <= 0.5 * width ? 0 : (difference > 0 ? -width : width) * Math.floor(distance / width + 0.5)
    }

    /**
     * Proves a donor's complete polynomial B-spline lies strictly between adjacent cut lines.
     * Planar B-spline bounds calculation bounds an in-domain curve by its poles. Using the full
     * basis also bounds a trimmed subarc, without segmenting it. Extrapolation, contact within
     * the intersector tolerance, and additional periodic copies retain the full solve.
     * @param {object} curve Donor 2D curve in working parametric units.
     * @param {number[]} domain Ordered edge trim in the stored basis.
     * @param {number} seam Cutting-line U coordinate.
     * @param {number} period Grid span.
     * @returns {boolean} Whether the trimmed curve provably has no interior intersections.
     */
    static excludesSpline(curve, domain, seam, period) {
        const { degree, knotVector: knots, controlPoints: poles } = curve
        if (
            curve.type !== 'bspline_curve' || curve.periodic || curve.weights || !(period > 0) ||
            !Array.isArray(poles) || !Array.isArray(knots) || !Number.isInteger(degree) || degree < 1 ||
            poles.length <= degree || knots.length !== poles.length + degree + 1 ||
            !(knots[degree] <= domain[0] && domain[0] <= domain[1] && domain[1] <= knots[poles.length])
        ) {
            return false
        }

        let minimum = Infinity
        let maximum = -Infinity
        for (const pole of poles) {
            if (!Number.isFinite(pole?.[0]) || !Number.isFinite(pole[1])) {
                return false
            }
            minimum = Math.min(minimum, pole[0])
            maximum = Math.max(maximum, pole[0])
        }
        const shift = PeriodicCutPlacement.shift(minimum, seam, period)
        // Shell assembly's intersection tolerance is 1e-10 in the pcurve's numerical units.
        // Keep the larger parameter tolerance margin on both sides of the box.
        if (!(minimum + shift > seam - period + 1e-9 && maximum + shift < seam - 1e-9)) {
            return false
        }
        for (let index = 0; index < knots.length; index += 1) {
            if (!Number.isFinite(knots[index]) || (index && knots[index] < knots[index - 1])) {
                return false
            }
        }
        return knots[degree] < knots[poles.length]
    }
}
