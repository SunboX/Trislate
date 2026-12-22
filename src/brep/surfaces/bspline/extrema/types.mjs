/**
 * Target-independent part of one surface distance search grid.
 * @typedef {object} ExtremaWorkspace
 * @property {number} nu Number of U lattice parameters.
 * @property {number} nv Number of V lattice parameters.
 * @property {number} nodes Number of grid nodes, stored from slot zero.
 * @property {Float64Array} points Packed UV and XYZ coordinates of each node.
 * @property {Float64Array} chordLengthsSquared Node separation of each U edge, followed by the V edges.
 * @property {boolean} hasConfusedEdge Whether any chord fails the strict separation threshold.
 * @property {ExtremaGridBlockBounds|null} blocks Endpoint-selection bounds of a retained minimum-search grid, if all chords are separated.
 * @property {ExtremaScratch} scratch Storage that every target overwrites, shared by grids of this shape.
 */

/**
 * Target-dependent storage of a surface distance search grid. Slots number the nodes, then the U edges, the
 * V edges and the faces. It carries no value from one target to the next.
 * @typedef {object} ExtremaScratch
 * @property {number} nu Number of U lattice parameters.
 * @property {number} nv Number of V lattice parameters.
 * @property {number} uStart First U-edge slot, equal to the node count.
 * @property {number} vStart First V-edge slot.
 * @property {number} faceStart First face slot.
 * @property {Float64Array} distances Squared distance from each measured slot to the current projection target.
 * @property {Float64Array} probes Packed UV and XYZ coordinates of each edge and face probe, from slot `uStart`.
 * @property {Uint8Array} minimumRule Minimum-neighbor check required by each slot; depends on the shape alone.
 * @property {Int32Array} uEdges Selected owner slot for each U edge.
 * @property {Int32Array} vEdges Selected owner slot for each V edge.
 * @property {Int32Array} faces Selected owner slot for each face.
 * @property {Int32Array} insideU Row-major first node of each interior U-edge evaluation for the current target.
 * @property {Int32Array} insideV Row-major first node of each interior V-edge evaluation for the current target.
 * @property {Int32Array} corners Relative face corner proven for each block, or ExtremaGridBlocks.ACTIVE.
 * @property {Int32Array} runs First face column and end of each scanned run in one block row.
 * @property {Int32Array} borderRuns The same for a node row between two block rows.
 * @property {boolean} busy Whether a projection is currently using this storage.
 */

/**
 * Target-independent bounds that decide the edge owners of lattice blocks.
 * @typedef {object} ExtremaGridBlockBounds
 * @property {number} rows Number of blocks along U.
 * @property {number} columns Number of blocks along V.
 * @property {Float64Array} bounds Packed block records in U-major order.
 */

/**
 * Packed block evaluation of an extrema lattice. It writes the XYZ of node `(i, j)` at
 * `data[(i * vParameters.length + j) * stride + offset]` in U-major order and reports the nodes
 * it could not evaluate; those fall back to the single-node evaluator afterwards.
 * @callback SurfaceGridWriter
 * @param {number[]} uParameters Ordered U lattice.
 * @param {number[]} vParameters Ordered V lattice.
 * @param {Float64Array} data Packed workspace coordinates.
 * @param {number} stride Scalars per slot.
 * @param {number} offset Index of X inside a slot.
 * @returns {number[]|null} Ascending unwritten node indices, or null when every node was written.
 */

/**
 * Evaluates one surface distance search edge or face probe in place. It reads U and V at `data[offset]`
 * and `data[offset + 1]` and writes the surface point at `data[offset + 2..offset + 4]`.
 * @callback ExtremaProbeFill
 * @param {Float64Array} data Packed workspace coordinates.
 * @param {number} offset Index of the slot's U coordinate.
 * @returns {boolean} Whether the point was written; false exactly where the ordinary probe returns null.
 */

/**
 * @typedef {{resolveExtremaLattice(u: number[], v: number[], build: () => ExtremaWorkspace): ExtremaWorkspace}} ExtremaLatticeContext
 * @typedef {{u: number, v: number, point: number[], distance: number, type: string, uIndex: number, vIndex: number,
 *     debugEdges?: {lowerUEdge: number[], upperUEdge: number[], lowerVEdge: number[], upperVEdge: number[]}}} ExtremaSeed
 */

/**
 * @typedef {object} ExtremaParameterState
 * @property {number} uMin Lower bound of point-to-surface extrema initialization.
 * @property {number} uMax Upper U bound.
 * @property {number} vMin Lower V bound.
 * @property {number} vMax Upper V bound.
 * @property {number[]} first U/V spans of the first boundary-iso probe.
 * @property {number[]} last U/V spans retained after the final boundary-iso probe.
 * @property {number[][]} parameters Read-only U and V sampling axes.
 */

export {}
