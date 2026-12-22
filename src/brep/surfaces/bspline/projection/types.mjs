/**
 * Bounded B-spline isocurve with cached endpoint coordinates and continuation bounds.
 * @typedef {object} PreparedIsoCurve
 * @property {{type: 'bspline_curve', degree: number, controlPoints: number[][],
 * knotVector: number[], weights: number[]|null, periodic: boolean, domain: number[]}} curve
 * The descriptor identity also serves as the key for the polynomial span cache.
 * @property {number} first First natural variable parameter captured with the record.
 * @property {number} last Last natural variable parameter captured with the record.
 * @property {(number[]|null)[]} endpoints Cartesian points at the two natural limits, each null until first evaluated.
 * @property {number} projectionContinuationTolerance Precision of the cached continuation bounds, or NaN before first use.
 * @property {number[]|null} projectionContinuationBounds Parameter interval for that precision, or null until first use.
 */
export {}
