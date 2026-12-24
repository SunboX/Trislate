/**
 * Numeric evidence for the mapping between document UV and transferred 2D point.
 * Sampler-created pairs retain six scalars. External vectors retain independent
 * slices so their length, container type, and any additional ordinates survive.
 * @typedef {{u: number, v: number, workingU: number, workingV: number, scaleU: number, scaleV: number} |
 *   {coordinates: number[], workingUv: number[]|Float64Array, scale: number[]}} WorkingUvSnapshot
 */

/**
 * Wire of a face whose edges know their curves in the parameter plane.
 * @typedef {object} RangeWire
 * @property {{uv: number[], parameter: number, pcurve: object}[][]} chains Samples of each edge in the direction of the wire. The first
 *   and the last one lie at the ends of the edge.
 * @property {boolean} isReversed Whether the material lies on the right of the wire in the parameter plane, not on its left.
 * @property {number[][]} [range] Lowest and highest U and V of the wire.
 */

export {}
