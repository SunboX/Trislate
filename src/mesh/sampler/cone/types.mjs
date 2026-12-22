/**
 * Measurements of one projected line construction call.
 * @typedef {object} ConicalProjectionCapture
 * @property {number[][]|null} probes Canonical endpoint and adjacent UVs before period repair, or null until projected.
 * @property {number} [chordDistance] Maximum normal-line distance in working units, only for a complete regular acceptance.
 */

/**
 * Everything that one projection on a cone derived from its endpoint hints.
 * @typedef {object} ConicalProjectionRecord
 * @property {boolean} recompute Whether line fitting's periodic repair asked for new endpoint projections.
 * @property {number} firstU Repaired U of the starting endpoint.
 * @property {number} lastU Repaired U of the final endpoint.
 * @property {number|null} start Lower limit of the starting hint's period, or null without a starting hint.
 * @property {number|null} precision Source-unit projection precision, or null when already in the outer key.
 * @property {number|undefined} chordDistance Maximum working normal-line distance, absent on singular or rejected chords.
 */

export {}
