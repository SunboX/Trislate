/**
 * Endpoint hints that one projection receives from its wire.
 * @typedef {object} EndpointHintSettings
 * @property {{point: number[], uv: number[]}[]} [endpointProjectionCache] Endpoints of the preceding curve, with working points, in traversal order.
 * @property {(number[]|null)[]} [endpointProjectionSeeds] Starting and ending UV hints, read when there is no preceding curve.
 */

/**
 * Probes of line fitting that depend only on the curve interval, the cylinder and the working scale.
 * @typedef {object} CylinderProbeLattice
 * @property {number[][]} points First, second, penultimate and last curve points in working units.
 * @property {number[][]} probes Their canonical UVs before the periodic repair.
 * @property {number[]} thresholds Least squared cache tolerance of each lookup in visiting order.
 */

/**
 * Everything that one completed fit derived from its precision and endpoint hints.
 * @typedef {object} CylinderProjectionRecord
 * @property {boolean} recompute Whether line fitting's periodic repair asked for new projections.
 * @property {number} firstU Repaired U of the starting endpoint.
 * @property {number} lastU Repaired U of the final endpoint.
 * @property {number|null} start Lower limit of the saved starting endpoint's period, or null without one.
 * @property {number|null} workingStart The same limit for the retained working-unit coordinate.
 * @property {number} tolerance Distance tolerance of the rejected chord test.
 * @property {number} chordDistance Offending distance that rejects every smaller tolerance, or negative infinity.
 * @property {number|null} fitPrecision precision read by the interpolation, or null when it was not read.
 */

export {}
