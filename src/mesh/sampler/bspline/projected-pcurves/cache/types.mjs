/**
 * Preserves producer-owned curve coefficients before the first wire can modify them.
 * @callback PcurveSnapshot
 * @param {object} pcurve Fresh projected curve whose arrays belong to the producer.
 * @param {{bytes: number}} storage Scratch budget to increase by the retained snapshot's size.
 * @returns {(() => object)|null} Factory for independent copies, or null to preserve arbitrary property descriptors.
 */

/**
 * Pcurve construction settings that influence a cylinder's 3D endpoint probes, UV walk and interpolator.
 * @typedef {object} CylinderFitOptions
 * @property {number} [lengthUnitScale] Working length units per source unit.
 * @property {number} [modelPrecision] Source transfer precision.
 * @property {number} [repairPrecision] Source topology repair tolerance.
 * @property {number} [workingModelPrecision] Working-space transfer precision.
 * @property {boolean} [reverseProjectionWalk] Owner's reversed edge walk.
 * @property {boolean} [workingCurveAlreadyTransferred] Curve already uses working coordinates.
 * @property {number[]} [workingCurveDomain] Explicit working interval.
 * @property {number[]} [computedProjectionEndpointTolerances] Ordered endpoint tolerances in working units.
 * @property {(number[]|null)[]} [endpointProjectionSeeds] Ordered starting and ending UV hints.
 * @property {{point: number[], uv: number[]}[]} [endpointProjectionCache] Previous working 3D points and document UVs in wire order.
 * @property {object} [surfaceProjectionResult] Caller-owned mutation destination.
 * @property {number|string} [debugEdgeId] Identifier used by projection diagnostics.
 * @property {boolean} [replaySharedEdgeReplacements] Whether the operation applies shared edge replacements.
 */

/**
 * Evidence that one cylinder projection returns together with a completed fit.
 * @typedef {object} CylinderFitCapture
 * @property {object|null} spline Completed interpolation, or null for a chord and a failed projection.
 * @property {{recompute: boolean, endpoints: number[][], endpointSeeds: (number[]|null)[], normalLineCheck: object}|null} projection Rejected endpoint chord.
 * @property {import('../../../cylinder/types.mjs').CylinderProbeLattice|null} lattice Endpoint chord probes before periodic repair.
 * @property {boolean} readsPrecision Whether the interpolation separated collapsed points by the projection precision.
 */

/**
 * Completed fits of one B-spline interval on one cylinder.
 * @typedef {object} CylinderFitInterval
 * @property {number} first Trim start.
 * @property {number} last Trim end.
 * @property {number} scale Working units per source unit.
 * @property {boolean} alreadyTransferred Whether the curve already uses working coordinates.
 * @property {import('../../../cylinder/projection-records.mjs').CylinderProjectionRecords} records Fits for different precisions and endpoint hints.
 */
export {}
