/**
 * Numeric evidence for the mapping between document UV and transferred 2D point.
 * Sampler-created pairs retain six scalars. External vectors retain independent
 * slices so their length, container type, and any additional ordinates survive.
 * @typedef {{u: number, v: number, workingU: number, workingV: number, scaleU: number, scaleV: number} |
 *   {coordinates: number[], workingUv: number[]|Float64Array, scale: number[]}} WorkingUvSnapshot
 */

export {}
