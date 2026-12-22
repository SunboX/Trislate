/**
 * @typedef {object} PointCurve
 * @property {'bspline_curve'} type B-spline in parametric or model space.
 * @property {number} degree Degree of the basis functions.
 * @property {number[][]} controlPoints Principal poles, with two or three coordinates per pole.
 * @property {number[]} knotVector Flat knots including multiplicities and any periodic extensions.
 * @property {number[]} [weights] Rational weights, one per principal pole.
 * @property {number[]} [domain] Trim interval, defaulting to the natural interval of the basis.
 * @property {boolean} [periodic] Whether pole indices wrap around the principal pole array.
 * @property {boolean} [parameterPeriodic] Whether transferred parameters have a periodic domain.
 * @property {number[]} [periodicDomain] Original period limits for a transferred curve.
 */

/**
 * @typedef {object} ProjectionDerivativeAdaptor
 * @property {function(number, number): number[][]} read Returns independent position and derivatives up to order one or two.
 * @property {function(number): boolean} sharesPolynomialDerivatives Whether first derivative and second derivative use the same point and tangent at this parameter.
 * @property {function(number, number, Float64Array): boolean} readInto Writes the interior first derivative or second derivative of `read` into packed
 * storage (position, tangent, second derivative), or returns false when the caller must use `read`.
 */
/**
 * @typedef {object} ProjectedSegmentMinimum
 * @property {number} parameter Retained parameter in the 3D curve adaptor.
 * @property {number[]} point Independently owned Cartesian point at that station.
 * @property {number} distance Squared distance from the target in working coordinates.
 */

/**
 * @callback ProjectedSegmentSampler
 * @param {number[]} target Target in working coordinates.
 * @param {number} start First lattice parameter.
 * @param {number} step Increment between adjacent stations.
 * @param {number} segments Number of intervals between the two inclusive endpoints.
 * @param {number} limit Squared distance to beat.
 * @returns {ProjectedSegmentMinimum|null} Strictly closer station, or null when the previous station wins.
 */
export {}
