import { BsplineKnotInsertion } from './bspline-knot-insertion.mjs'

/**
 * Extracts a segment of a nonperiodic clamped B-spline by inserting both trim knots.
 * Use a tolerance of 2e-9 in parameter space, reduced to 1% of the span for narrower trims
 * and bounded below by the representable spacing near the interval endpoints.
 * @param {object} curve Compact knots, multiplicities, control points, degree and optional weights.
 * @param {number} first Clipped first parameter.
 * @param {number} last Clipped last parameter.
 * @returns {object} Segment knots, multiplicities, control points and optional weights.
 */
export function segmentNonperiodicBspline(curve, first, last) {
    const { degree, knots, multiplicities, controlPoints, weights } = curve
    const span = Math.abs(last - first)
    const maximumSegmentTolerance = 2 * (1e-7 * 0.01)
    const segmentTolerance = span < maximumSegmentTolerance ? span * 0.01 : maximumSegmentTolerance
    const epsilon = Math.max(
        segmentTolerance,
        BsplineKnotInsertion.knotComparisonEpsilon(Math.max(Math.abs(first), Math.abs(last), Math.abs(knots[0]), Math.abs(knots.at(-1))))
    )
    const inserted = BsplineKnotInsertion.insertTrimKnots(
        { degree, periodic: false, knots, mults: multiplicities, poles: controlPoints, weights: weights ?? null },
        [first, last],
        epsilon
    )
    /**
     * Selects the following knot when it lies within the insertion tolerance.
     * @param {number} parameter Trim parameter in the original curve domain.
     * @returns {number} Zero-based index of the selected compact knot.
     */
    const locate = (parameter) => {
        let index = 0
        while (index + 1 < inserted.knots.length && inserted.knots[index + 1] <= parameter) {
            index += 1
        }
        index = Math.min(index, inserted.knots.length - 2)
        if (Math.abs(inserted.knots[index + 1] - parameter) <= epsilon) {
            index += 1
        }
        return index
    }
    const lower = locate(first)
    let upper = locate(last)
    if (upper === lower) {
        upper += 1
    }
    const start = inserted.mults.slice(0, lower + 1).reduce((sum, value) => sum + value, 0) - degree - 1
    const end = inserted.mults.slice(0, upper + 1).reduce((sum, value) => sum + value, 0) - degree - 1
    const selectedKnots = inserted.knots.slice(lower, upper + 1)
    const selectedMults = inserted.mults.slice(lower, upper + 1)
    selectedMults[0] = selectedMults[selectedMults.length - 1] = degree + 1
    return {
        knots: selectedKnots,
        multiplicities: selectedMults,
        controlPoints: inserted.poles.slice(start, Math.min(end + 1, inserted.poles.length)),
        weights: inserted.weights?.slice(start, Math.min(end + 1, inserted.poles.length)) ?? null
    }
}
