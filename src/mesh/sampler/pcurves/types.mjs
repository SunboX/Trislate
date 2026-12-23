/**
 * Shared parameterization deviation of one retained pcurve, kept for its 3D curve during a private import.
 * @typedef {object} ParameterMeasurement
 * @property {object} support Exact-data witness of the support, shared by its evaluator copies.
 * @property {object} pcurve Measured pcurve.
 * @property {number} first Lower bound of the adaptor interval.
 * @property {number} last Upper bound of the adaptor interval.
 * @property {number} scale Working units per source unit.
 * @property {number|null} tolerance Enlarged working tolerance, or null for an invalid evaluation.
 */

/**
 * Completed projections of one ellipse interval on one cylinder.
 * @typedef {object} EllipseProjectionInterval
 * @property {number} first Increasing interval start.
 * @property {number} last Increasing interval end.
 * @property {number} scale Working units per source unit.
 * @property {number[]|null} trim Explicit working interval, when one was supplied.
 * @property {import('../cylinder/edge-pcurves.mjs').CylinderProjectionRecords} records Fits for different precisions and endpoint hints.
 */

/**
 * Inputs of one ellipse projection and the earlier projections of the same pair of geometries.
 * @typedef {object} EllipseProjectionQuery
 * @property {number} first Increasing interval start.
 * @property {number} last Increasing interval end.
 * @property {number} scale Working units per source unit.
 * @property {number[]|null} trim Explicit working interval, when one was supplied.
 * @property {number} precision pcurve construction working precision.
 * @property {object} settings Projection settings holding the endpoint hints of this visit.
 * @property {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
 * @property {EllipseProjectionInterval[]} intervals Projected intervals of this pair.
 * @property {EllipseProjectionInterval|null} interval Interval of this visit, or null for a new one.
 */

/**
 * Cylindrical or conical face whose outline the mesher reads once for all its edges.
 * @typedef {object} MeshingPcurveFace
 * @property {object} lifetime Private import that owns the face.
 * @property {object} surface Converted supporting surface.
 * @property {object|null} validated Outline that wire repair completed and `ValidatedCylinderFace` kept for this face, if any.
 * @property {unknown[]|null} inputs Every value that the outline depends on, or null before its first projection.
 * @property {Map<number, ((parameters: number[], curve: object, settings: object, initialNodeCount: number) => number[])|null>|null} splitters
 *     Splitter by edge id for these inputs, or null when a curve of the outline has no pcurve on the surface.
 */

/**
 * Values of one wire's stored pcurves, split into coordinates and the structure around them. Immutable after its creation.
 * @typedef {object} WirePcurveValues
 * @property {number[]} numbers Identities, coordinates, knots, weights and parameters in visiting order.
 * @property {(number|string|boolean|null|undefined)[]} layout Structure tokens, lengths, slot indices, property names and other scalars.
 */

/**
 * Tolerances of one wire before its neighbours are repaired.
 * @typedef {object} WireGapTolerances
 * @property {Map<number, number>} edgeToleranceById Edge tolerances by topological identity.
 * @property {Map<number, number>} vertexToleranceById Vertex tolerances by topological identity.
 * @property {WirePcurveValues|null} pcurves Stored pcurves of that moment, or null when none were given or they are not plain data.
 */

export {}
