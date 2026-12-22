/**
 * STEP fields used to validate the basis and control points of a B-spline curve.
 * @typedef {object} BsplineCurveSource
 * @property {number} degree Curve degree.
 * @property {(object|null)[]} poles Linked control points.
 * @property {'BEZIER_CURVE'|'UNIFORM_CURVE'|'QUASI_UNIFORM_CURVE'|null} implicitKnots Subtype that implies its knots, or null
 *     when the file lists them.
 * @property {unknown} multiplicities Listed knot multiplicities.
 * @property {unknown} knots Listed knot values.
 * @property {unknown} weights Listed weights of a rational curve, or null.
 */

export {}
