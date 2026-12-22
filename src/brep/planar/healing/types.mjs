/**
 * One edge at a shared vertex, described for `SharedVertexSeparation`.
 * @typedef {object} VertexProbe
 * @property {object|null} spline B-spline pcurve with `controlPoints`, `knotVector`, `degree` and optional `weights`, or null for a line.
 * @property {boolean} forward Whether the vertex lies at the lower limit of the edge range.
 * @property {number} parameter Curve parameter of the probe.
 * @property {number} u First UV coordinate of the pcurve at the vertex.
 * @property {number} v Second UV coordinate of the pcurve at the vertex.
 * @property {number} directionU First component of the unit tangent that leaves the vertex.
 * @property {number} directionV Second component of that tangent.
 * @property {number} distance UV distance between the vertex and the probe point of a line, or between the first two control points of a B-spline.
 * @property {number} share Smallest share of `distance` that the edge has covered along the tangent from the probe on. It is 1 for a line.
 * @property {number} speed Length of the pcurve derivative at the vertex.
 */

export {}
