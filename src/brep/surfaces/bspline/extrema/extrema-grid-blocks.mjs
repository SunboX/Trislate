/**
 * Proves for square blocks of a surface distance search lattice which endpoint every grid edge selects.
 *
 * For an edge from node A to node B, grid edge parameter calculation compares |T-A|^2 - |T-B|^2 with the squared
 * chord. In exact arithmetic that difference is 2 (T-A).(B-A) - |B-A|^2, so the edge keeps A when
 * (T-A).(B-A) <= 0 and B when (T-B).(B-A) >= 0. Both are linear in the target T. Interval bounds of the
 * edge vectors of a block therefore decide all of its edges with two dot products. A margin far above the
 * rounding error of the comparison makes that decision equal to the rounded one; every block
 * closer to a change of sign is left to the ordinary scan.
 */
export class ExtremaGridBlocks {
    /** Faces per block side. A block reads `SIZE + 1` nodes along each axis. */
    static SIZE = 6
    /** Block whose edges and faces need the ordinary scan. */
    static ACTIVE = -1
    // Values per block: center, squared half diagonal, then for U and V edges the center and half
    // width of the edge-vector interval, the least (A-P).(B-A) and the greatest (B-P).(B-A).
    static #STRIDE = 20
    // The rounded comparison and these bounds accumulate less than 2^-46 (|T-P|^2 + r^2).
    static #MARGIN = 2 ** -40

    /**
     * Precomputes the target-independent bounds of every block.
     * @param {Float64Array} points Packed node coordinates with five scalars per node, XYZ from index two.
     * @param {number} nu Number of U lattice parameters.
     * @param {number} nv Number of V lattice parameters.
     * @returns {import('./types.mjs').ExtremaGridBlockBounds} Block bounds in U-major order.
     */
    static create(points, nu, nv) {
        const size = ExtremaGridBlocks.SIZE
        const rows = Math.ceil((nu - 1) / size)
        const columns = Math.ceil((nv - 1) / size)
        const bounds = new Float64Array(rows * columns * ExtremaGridBlocks.#STRIDE)
        let offset = 0
        for (let row = 0; row < rows; row += 1) {
            const firstU = row * size
            const lastU = Math.min(firstU + size, nu - 1)
            for (let column = 0; column < columns; column += 1) {
                const firstV = column * size
                const lastV = Math.min(firstV + size, nv - 1)
                ExtremaGridBlocks.#writeCenter(points, nv, firstU, lastU, firstV, lastV, bounds, offset)
                ExtremaGridBlocks.#writeEdges(points, nv, nv, firstU, lastU - 1, firstV, lastV, bounds, offset, offset + 4)
                ExtremaGridBlocks.#writeEdges(points, nv, 1, firstU, lastU, firstV, lastV - 1, bounds, offset, offset + 12)
                offset += ExtremaGridBlocks.#STRIDE
            }
        }
        return { rows, columns, bounds }
    }

    /**
     * Writes the center of a block's bounding box and its squared half diagonal.
     * @param {Float64Array} points Packed node coordinates.
     * @param {number} nv Number of nodes per lattice row.
     * @param {number} firstU First node row.
     * @param {number} lastU Last node row, inclusive.
     * @param {number} firstV First node column.
     * @param {number} lastV Last node column, inclusive.
     * @param {Float64Array} bounds Block records.
     * @param {number} offset Start of this block's record.
     * @returns {void}
     */
    static #writeCenter(points, nv, firstU, lastU, firstV, lastV, bounds, offset) {
        let lowerX = Infinity
        let lowerY = Infinity
        let lowerZ = Infinity
        let upperX = -Infinity
        let upperY = -Infinity
        let upperZ = -Infinity
        for (let u = firstU; u <= lastU; u += 1) {
            let at = (u * nv + firstV) * 5 + 2
            for (let v = firstV; v <= lastV; v += 1) {
                const x = points[at]
                const y = points[at + 1]
                const z = points[at + 2]
                lowerX = Math.min(lowerX, x)
                lowerY = Math.min(lowerY, y)
                lowerZ = Math.min(lowerZ, z)
                upperX = Math.max(upperX, x)
                upperY = Math.max(upperY, y)
                upperZ = Math.max(upperZ, z)
                at += 5
            }
        }
        const halfX = 0.5 * (upperX - lowerX)
        const halfY = 0.5 * (upperY - lowerY)
        const halfZ = 0.5 * (upperZ - lowerZ)
        bounds[offset] = lowerX + halfX
        bounds[offset + 1] = lowerY + halfY
        bounds[offset + 2] = lowerZ + halfZ
        bounds[offset + 3] = halfX * halfX + halfY * halfY + halfZ * halfZ
    }

    /**
     * Writes the edge-vector interval and the two extreme offsets of one edge direction of a block.
     * @param {Float64Array} points Packed node coordinates.
     * @param {number} nv Number of nodes per lattice row.
     * @param {number} step Node index difference between an edge's endpoints.
     * @param {number} firstU First node row that starts an edge.
     * @param {number} lastU Last node row that starts an edge, inclusive.
     * @param {number} firstV First node column that starts an edge.
     * @param {number} lastV Last node column that starts an edge, inclusive.
     * @param {Float64Array} bounds Block records.
     * @param {number} center Start of this block's record, holding its center.
     * @param {number} offset Start of this direction's eight scalars.
     * @returns {void}
     */
    static #writeEdges(points, nv, step, firstU, lastU, firstV, lastV, bounds, center, offset) {
        const px = bounds[center]
        const py = bounds[center + 1]
        const pz = bounds[center + 2]
        let lowerX = Infinity
        let lowerY = Infinity
        let lowerZ = Infinity
        let upperX = -Infinity
        let upperY = -Infinity
        let upperZ = -Infinity
        let leastStart = Infinity
        let greatestEnd = -Infinity
        for (let u = firstU; u <= lastU; u += 1) {
            for (let v = firstV; v <= lastV; v += 1) {
                const a = (u * nv + v) * 5 + 2
                const b = a + step * 5
                const x = points[b] - points[a]
                const y = points[b + 1] - points[a + 1]
                const z = points[b + 2] - points[a + 2]
                lowerX = Math.min(lowerX, x)
                lowerY = Math.min(lowerY, y)
                lowerZ = Math.min(lowerZ, z)
                upperX = Math.max(upperX, x)
                upperY = Math.max(upperY, y)
                upperZ = Math.max(upperZ, z)
                const start = (points[a] - px) * x + (points[a + 1] - py) * y + (points[a + 2] - pz) * z
                const end = (points[b] - px) * x + (points[b + 1] - py) * y + (points[b + 2] - pz) * z
                leastStart = Math.min(leastStart, start)
                greatestEnd = Math.max(greatestEnd, end)
            }
        }
        bounds[offset] = 0.5 * (lowerX + upperX)
        bounds[offset + 1] = 0.5 * (lowerY + upperY)
        bounds[offset + 2] = 0.5 * (lowerZ + upperZ)
        bounds[offset + 3] = 0.5 * (upperX - lowerX)
        bounds[offset + 4] = 0.5 * (upperY - lowerY)
        bounds[offset + 5] = 0.5 * (upperZ - lowerZ)
        bounds[offset + 6] = leastStart
        bounds[offset + 7] = greatestEnd
    }

    /**
     * Classifies every block for one target.
     * @param {import('./types.mjs').ExtremaGridBlockBounds} blocks Bounds of an ordinary grid, all of whose chords
     * exceed the difference tolerance.
     * @param {number[]} target Cartesian projection target. A target that is not finite leaves all blocks active.
     * @param {number} nv Number of nodes per lattice row.
     * @param {Int32Array} corners Receives per block the node offset from a face's lower vertex to the corner that owns
     * the face, or {@link ExtremaGridBlocks.ACTIVE}.
     * @returns {void}
     */
    static classify(blocks, target, nv, corners) {
        const { bounds } = blocks
        const tx = target[0]
        const ty = target[1]
        const tz = target[2]
        const margin = ExtremaGridBlocks.#MARGIN
        const count = blocks.rows * blocks.columns
        for (let block = 0, at = 0; block < count; block += 1, at += 20) {
            const x = tx - bounds[at]
            const y = ty - bounds[at + 1]
            const z = tz - bounds[at + 2]
            const ax = Math.abs(x)
            const ay = Math.abs(y)
            const az = Math.abs(z)
            const scale = x * x + y * y + z * z + bounds[at + 3]
            // Grid edge parameter calculation takes the interior branch for Infinity - Infinity.
            // A rounded box center P can lie up to the full diagonal 2r from a node A. Thus
            // |T-A|² <= (|T-P| + 2r)² <= 5 (|T-P|² + r²). Reserve the next power of two for rounding.
            if (!(scale <= Number.MAX_VALUE / 8)) {
                corners[block] = ExtremaGridBlocks.ACTIVE
                continue
            }
            const limit = margin * scale
            let corner = ExtremaGridBlocks.ACTIVE
            let middle = x * bounds[at + 4] + y * bounds[at + 5] + z * bounds[at + 6]
            let spread = ax * bounds[at + 7] + ay * bounds[at + 8] + az * bounds[at + 9]
            // (T-A).(B-A) = (T-P).(B-A) - (A-P).(B-A), and likewise for the second endpoint.
            if (middle + spread - bounds[at + 10] < -limit) {
                corner = 0
            } else if (middle - spread - bounds[at + 11] > limit) {
                corner = nv
            }
            if (corner >= 0) {
                middle = x * bounds[at + 12] + y * bounds[at + 13] + z * bounds[at + 14]
                spread = ax * bounds[at + 15] + ay * bounds[at + 16] + az * bounds[at + 17]
                if (middle - spread - bounds[at + 19] > limit) {
                    corner += 1
                } else if (!(middle + spread - bounds[at + 18] < -limit)) {
                    corner = ExtremaGridBlocks.ACTIVE
                }
            }
            corners[block] = corner
        }
    }
}
