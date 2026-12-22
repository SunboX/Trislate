/**
 * @typedef {object} StoredFace
 * @property {number} firstNode Zero-based mesh offset of this face's first retained node.
 * @property {number[][]} positions Ordered indexed triangulation nodes in transferred units.
 * @property {number[][]} normals Intrinsic unit direction triples from the stored triangulation.
 * @property {number[][]} [surfaceNormals] Optional analytic directions with the same node indexing.
 * @property {boolean} reversed Whether to reverse directions after the occurrence transformation.
 */

/**
 * @typedef {object} StoredTriangulation
 * @property {StoredFace[]} faces Triangulated faces in mesh order.
 * @property {number} [nodeCount] Retained nodes when the original attribute export was deferred.
 * @property {number[][]} matrix Occurrence location in transferred units.
 * @property {number|null} form Placement form, or null when inferred from the matrix.
 * @property {number[][]} [homogeneousRotation] Orthogonal part of a scaled placement.
 * @property {number} [uniformScale] Signed scale of a scaled placement.
 */

export {}
