/**
 * @typedef {object} BrepReference
 * @property {number} id One-based shape index, numbered backwards from the last definition.
 * @property {number} location Placement in the parent coordinate system, or 0 for identity.
 * @property {'+'|'-'|'i'|'e'} orientation Forward, reversed, internal or external use.
 */

/**
 * @typedef {object} BrepPcurve
 * @property {number} curve First parameter-space curve index.
 * @property {number} [other] Second index for the opposite side of a seam.
 * @property {number} surface Supporting surface index.
 * @property {number} location Surface placement index.
 * @property {number} first Start parameter.
 * @property {number} last End parameter.
 */

/**
 * @typedef {object} BrepShape
 * @property {'Ve'|'Ed'|'Wi'|'Fa'|'Sh'|'So'|'CS'|'Co'} type Topological dimension and kind.
 * @property {BrepReference[]} children Oriented uses in file order.
 * @property {boolean} closed Closed flag from the shape definition.
 * @property {number} [tolerance] Local geometric tolerance in model units.
 * @property {number[]} [point] Vertex coordinates in the definition frame.
 * @property {number} [location] Placement index of the edge curve or face surface.
 * @property {number} [curve] Spatial curve index for a non-degenerate edge.
 * @property {number} [first] Starting parameter of the spatial curve.
 * @property {number} [last] Ending parameter of the spatial curve.
 * @property {BrepPcurve[]} [pcurves] Parameter-space representations on incident surfaces.
 * @property {boolean} [degenerate] Whether the edge collapses to a point in space.
 * @property {number} [surface] Supporting surface index for a face.
 */

/**
 * @typedef {object} BrepDocument
 * @property {number[][]} locations Row-major 3×4 placements with identity at index zero.
 * @property {number[][]} pcurves One-based 2D curves, each starting with its kind code.
 * @property {number[][]} curves One-based 3D curves, each starting with its kind code.
 * @property {number[][]} surfaces One-based surfaces, each starting with its kind code.
 * @property {BrepShape[]} shapes Definitions indexed by the one-based numbers used in references.
 * @property {BrepReference} root Final use specifying model orientation and placement.
 */

export {}
