/**
 * One transferred edge occurrence and its fields when the private copy was healed.
 * @typedef {object} HandoffOccurrence
 * @property {object} original Edge occurrence of the original shape.
 * @property {object|undefined} polygon Supplied edge polygon of the settings, if there is one.
 * @property {object} fields Shallow copy of its fields. The mesher replaces edge fields and never edits their values in place.
 */

/**
 * One face of a healed component in shell transfer order.
 * @typedef {object} HandoffFace
 * @property {object} original Original face owner record.
 * @property {object} fields Shallow copy of its fields.
 * @property {object|null} copy Private owner record that is healed; released when the face is complete.
 * @property {{array: object[], edges: object[]}[]} wires Original edge arrays and their members, healed wires before transfer wires.
 * @property {HandoffOccurrence[]} occurrences Every edge occurrence of those arrays.
 * @property {object|undefined} precision Retained repair precision of the private record.
 * @property {HandoffOutcome|null} outcome What healing this face does to the shared topology, once it is complete.
 * @property {{edge: object, uvs: (number[]|null)[]}[]} projections Final projection continuation per original occurrence.
 * @property {{source: object[], wire: object}[]} healed Healed wires on the original occurrences, by original edge array.
 */

/**
 * Shared topology values that the following faces of a component read and this face can change.
 * @typedef {object} HandoffOutcome
 * @property {HandoffTolerances} edges Edge tolerances after this face.
 * @property {HandoffTolerances} vertices Vertex tolerances after this face.
 */

/**
 * Tolerances of a fixed set of edges or vertices at one moment.
 * @typedef {object} HandoffTolerances
 * @property {number[]} ids Topological identities.
 * @property {(number|undefined)[]} values Tolerance of each identity, undefined before it has one.
 */

export {}
