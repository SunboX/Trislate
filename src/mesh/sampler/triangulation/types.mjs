/**
 * Line or circle edge in the coordinates of a planar face, in wire direction and working units.
 * @typedef {object} UncrossedCurve
 * @property {number} startU First coordinate of the start.
 * @property {number} startV Second coordinate of the start.
 * @property {number} endU First coordinate of the end.
 * @property {number} endV Second coordinate of the end.
 * @property {number} centerU First coordinate of the circle center, 0 for a line.
 * @property {number} centerV Second coordinate of the circle center, 0 for a line.
 * @property {number} radius Circle radius, 0 for a line.
 * @property {number} turn 1 for a circle that turns to the left, -1 to the right, 0 for a line.
 * @property {number} sweep Positive angle between start and end, 0 for a line.
 * @property {number} minU Lower bound of the first coordinate.
 * @property {number} maxU Upper bound of the first coordinate.
 * @property {number} minV Lower bound of the second coordinate.
 * @property {number} maxV Upper bound of the second coordinate.
 * @property {number} [step] Lower bound for the distance of two neighbouring polygon nodes of a circle.
 * @property {UncrossedCurve|null} next Following edge of the wire; the curve itself in a wire with one edge.
 */

/**
 * Edge occurrence of a wire whose stored pcurve the edge check evaluates.
 * @typedef {object} CheckerWireEdge
 * @property {object} edge Edge occurrence of the face.
 * @property {{evaluateUv: (parameter: number) => number[]}} evaluation Evaluation of the pcurve at parameters of the 3D curve.
 * @property {number[]} [uvScale] Factors from the units of the pcurve to working units.
 * @property {boolean} [startsRing] Whether a wire around a closed surface starts here, one period beside the end of its last edge.
 * @property {boolean} [endsRing] Whether such a wire ends here.
 */

export {}
