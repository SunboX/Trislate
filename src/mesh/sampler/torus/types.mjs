/**
 * Wires of a toroidal face in which its circles look for the cuts of a missing seam.
 * @typedef {object} ToroidalCutWires
 * @property {{chains: object[]}[]|null} wires Projected wires, the companion of the full latitude last. Null for unsupported curves.
 * @property {number} seamU Angle of the seam, or NaN when the wires leave none.
 * @property {Map<number, {chain: object, companion: boolean}[]>} chainsByEdge Chains of every edge, empty without a seam. `companion` marks
 *     the wire that the repair translates along V.
 */

export {}
