/**
 * Classifies transitions between a line and a parametric curve.
 * A vanishing tangent falls back to the second derivative. The fixed 1e-12 squared derivative
 * and 1e-8 angular thresholds classify transitions independently of deflection.
 * @param {number[]} lineDirection Unit line tangent.
 * @param {number[][]} derivatives Curve point, first derivative and second derivative.
 * @returns {number[]} First/second transition types, situations and opposite flag.
 */
export function determineLineCurveTransition(lineDirection, derivatives) {
    let tangent = derivatives[1],
        curvature = true
    /**
     * Measures 2D vector squared magnitude.
     * @param {number[]} v V coordinate in the surface parameter space.
     * @returns {number} Value.
     */
    const square = (v) => v[0] * v[0] + v[1] * v[1]
    if (square(tangent) <= 1e-12) {
        tangent = derivatives[2]
        curvature = false
        if (square(tangent) <= 1e-12) {
            return [3, 3, 2, 2, false]
        }
    }
    const cross = lineDirection[0] * tangent[1] - lineDirection[1] * tangent[0]
    const norm = Math.sqrt(square(lineDirection)) * Math.sqrt(square(tangent))
    if (Math.abs(cross) > 1e-8 * norm) {
        return cross < 0 ? [0, 1, 2, 2, false] : [1, 0, 2, 2, false]
    }
    const opposite = lineDirection[0] * tangent[0] + lineDirection[1] * tangent[1] < 0
    const value = curvature ? -lineDirection[1] * derivatives[2][0] + lineDirection[0] * derivatives[2][1] : 0
    if (Math.abs(value) <= 1e-8) {
        return [2, 2, 2, 2, opposite]
    }
    if (value > 0) {
        return [2, 2, opposite ? 0 : 1, 0, opposite]
    }
    return [2, 2, opposite ? 1 : 0, 1, opposite]
}
