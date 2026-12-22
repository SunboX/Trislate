/**
 * B-spline surface patch cache coefficients of one exact B-spline surface span pair, plus the last point evaluation first-axis row.
 * @typedef {object} SurfaceSpanPolynomial
 * @property {number[]} cache Span-center polynomial coefficients, outer-axis power major, in working units.
 * @property {3|4} dimension Cartesian or homogeneous components per coefficient.
 * @property {number} uDegree U degree of the support.
 * @property {number} vDegree V degree of the support.
 * @property {number} centerU Span-center U parameter.
 * @property {number} centerV Span-center V parameter.
 * @property {number} halfSpanU Half the U knot interval.
 * @property {number} halfSpanV Half the V knot interval.
 * @property {number} inverseHalfSpanU Reciprocal used by the derivative parameter normalization.
 * @property {number} inverseHalfSpanV Reciprocal used by the derivative parameter normalization.
 * @property {'u'|'v'} maxDegreeAxis Axis that B-spline surface patch cache reduces first.
 * @property {number} pointPolynomialParameter Local first-axis parameter of `pointPolynomialCoefficients`.
 * @property {number[]|null} pointPolynomialCoefficients Entry-owned row for that parameter, or null before the first point evaluation.
 */

/**
 * One grid column of surface grid evaluation's U-major tensor evaluation, retaining its own first-axis row.
 * @typedef {object} GridColumnPolynomial
 * @property {SurfaceSpanPolynomial|null} spanPolynomial Span entry whose row is retained, or null.
 * @property {number} polynomialParameter Local first-axis parameter of the retained row.
 * @property {number[]|null} coefficients Column-owned row storage, or null before the first row.
 */
/**
 * Packed surface evaluator position and first two derivatives state of one UV in working units: the point, then the U and V tangents,
 * the second U derivative, the mixed derivative and the second V derivative, three components each, at
 * offsets 0, 3, 6, 9, 12 and 15. Orders above the evaluated one hold zero vectors.
 * @typedef {Float64Array} PackedDerivativeState
 */
export {}
