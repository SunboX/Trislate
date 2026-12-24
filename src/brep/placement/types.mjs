/**
 * @typedef {number[][] & {uniformScale?: number, homogeneousRotation?: number[][]}} PlacementMatrix
 * @typedef {{matrix: PlacementMatrix, form: 0|2|7, uniformScale?: number, homogeneousRotation?: number[][]}} ShapePlacement
 */

/**
 * Parts into which a face divides an edge for all faces on it.
 * @typedef {object} SharedReplacement
 * @property {boolean} forward Whether the parts follow the curve of the edge.
 * @property {boolean} [physicalWire] Whether the parts are edges of their own with their own curves.
 * @property {object[]} pieces Parts in the order of the curve.
 * @property {number} [faceIndex] Place of the dividing face in the shell. Faces behind it see the parts before they create their curves.
 */

export {}
