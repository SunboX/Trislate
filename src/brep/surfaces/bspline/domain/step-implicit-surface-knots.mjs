/**
 * Expands one STEP quasi-uniform surface axis into compact knot data.
 *
 * Bounded surface conversion uses poleCount - degree + 1 evenly spaced knots,
 * with multiplicity one internally and degree + one at both endpoints. Rational
 * and polynomial surfaces use the same conversion before STEP B-spline surface construction.
 *
 * @param {number} degree Surface degree along this axis.
 * @param {number} poleCount Number of poles along this axis.
 * @returns {{knots: number[], multiplicities: number[]}|null} Implicit knot data.
 */
export function buildStepQuasiUniformSurfaceKnotData(degree, poleCount) {
    if (!Number.isInteger(degree) || degree <= 0 || !Number.isInteger(poleCount) || poleCount <= degree) {
        return null
    }
    const knotCount = poleCount - degree + 1
    const knots = Array.from({ length: knotCount }, (_, index) => index)
    const multiplicities = Array(knotCount).fill(1)
    multiplicities[0] = degree + 1
    multiplicities[knotCount - 1] = degree + 1
    return { knots, multiplicities }
}

/**
 * Converts a STEP Bezier axis exactly as bounded surface conversion does.
 * @param {number} degree Declared axis degree, validated by the B-spline constructor.
 * @returns {{knots: number[], multiplicities: number[]}} Clamped unit-domain knot data.
 */
export function buildStepBezierSurfaceKnotData(degree) {
    return { knots: [0, 1], multiplicities: [degree + 1, degree + 1] }
}
