/**
 * Shared polygons of a wire in the order in which its nodes are allocated.
 * @typedef {object} WirePolygons
 * @property {{position: number[], uv: null}[]} frontierLoop Nodes of the wire. Edges share the nodes at their common vertices.
 * @property {number[][]} edgePolygons Node indexes of each physical edge in the direction of its curve.
 * @property {number[]} edgeSourceIndexes Index of the source edge in the wire for each physical edge.
 * @property {(number|null)[][]} edgeParameters Curve parameters of the nodes of each physical edge, or null where the sampler kept none.
 */

export {}
