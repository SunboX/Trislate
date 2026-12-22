/**
 * Detached circumcircle index selector of one control triangulation, used by the min-size gate.
 * @typedef {object} MinSizeCircleSelection
 * @property {{selectTriangleIds: (point: number[]) => number[]}} selector Cell selector over the bound circles.
 * @property {Map<number, number>} offsets Offset in `nodes` of the triplet last bound for each element ID.
 * @property {Int32Array} nodes Triangle nodes in stored order, at the offsets of their index-buffer slots.
 */

/**
 * Point lookup over the persistent control-node registry of one refinement, retained across its control passes.
 * @typedef {object} ControlUvLookupCache
 * @property {{add: function(number): void, visit: function(number[], function(number): boolean): boolean}|null} lookup
 * Lookup indexing every registry entry, or null before the first pass.
 * @property {number[][]|null} registry Registry array the lookup reads.
 * @property {number} toleranceU U inspector radius the lookup was built for.
 * @property {number} toleranceV V inspector radius the lookup was built for.
 * @property {number} count Registry length after the last pass that used the lookup.
 */

export {}
