import { PcurveCache } from '../projected-pcurves/cache/pcurve.mjs'

/**
 * Shares the connectivity of equal constrained polygons within one private import.
 *
 * Constrained Delaunay triangulation is a pure function of the registered nodes, their order, the links between them, the
 * tolerance and the circumcircle index cells. Congruent faces of one model register exactly the same values, because
 * their parameter space does not contain the face location. One record holds all of these inputs as binary64
 * values and is accepted only when every bit is equal, including the sign of zero. Faces that differ by one
 * rounding step are triangulated separately. Records live in the bounded storage of the mesh operation.
 */
export class RepeatedPolygon {
    // Encoding buffer of the polygon being looked up. It only grows and is read before the next lookup starts.
    static #values = new Float64Array(1024)
    static #words = new Int32Array(RepeatedPolygon.#values.buffer)

    #key
    #input
    #indices = null
    #triangleOrders = null

    /**
     * Creates a record that waits for the result of its polygon.
     * @param {string} key Storage key derived from all input bits.
     * @param {Int32Array} input Owned copy of the encoded input.
     */
    constructor(key, input) {
        this.#key = key
        this.#input = input
    }

    /**
     * Finds the record of an equal polygon, or starts one for a polygon that has not been triangulated yet.
     *
     * The raw nodes decide duplicates and the frontier cleanup, the metric nodes decide the Delaunay predicates.
     * The face range itself enters the triangulation only through the metric nodes and the tolerance.
     * @param {number} boundaryCount Number of leading frontier nodes.
     * @param {number[][]} positions Frontier and interior nodes in face parameters.
     * @param {number[][]} geometryPositions The same nodes in the metric of the mesher.
     * @param {import('./types.mjs').ReplayPolygonOptions} options Options of a triangulation that discards its graph and records no diagnostics.
     * @returns {RepeatedPolygon|null} Record to read or to complete, or null when the polygon cannot be shared.
     */
    static resolve(boundaryCount, positions, geometryPositions, options) {
        const storage = PcurveCache.getPreparedTransferStorage()
        if (!storage || boundaryCount < 3) {
            return null
        }
        const length = RepeatedPolygon.#encode(boundaryCount, positions, geometryPositions, options)
        if (length === 0) {
            return null
        }
        const words = RepeatedPolygon.#words
        let hash = length
        for (let index = 0; index < length; index++) {
            hash = Math.imul(hash ^ words[index], 16777619)
            hash ^= hash >>> 15
        }
        const key = `polygon:${hash}`
        const record = storage.get(key)
        if (record && record.#hasInput(length)) {
            return record
        }
        return new RepeatedPolygon(key, words.slice(0, length))
    }

    /**
     * Writes every input of the triangulation into the shared buffer.
     * @param {number} boundaryCount Number of leading frontier nodes.
     * @param {number[][]} positions Frontier and interior nodes in face parameters.
     * @param {number[][]} geometryPositions The same nodes in the metric of the mesher.
     * @param {import('./types.mjs').ReplayPolygonOptions} options Triangulation options.
     * @returns {number} Number of 32-bit words written, or 0 when an option selects a path that is not shared.
     */
    static #encode(boundaryCount, positions, geometryPositions, options) {
        const { boundaryInsertionOrder, interiorInsertionOrder, constraintEdges, constraintBoundaryEdges, circleCellCounts } = options
        if (Array.isArray(boundaryInsertionOrder) || Array.isArray(interiorInsertionOrder) || RepeatedPolygon.#hasSeparateBase(options)) {
            return 0
        }
        const linkCount = Array.isArray(constraintEdges) ? constraintEdges.length : -1
        const boundaryLinkCount = Array.isArray(constraintBoundaryEdges) ? constraintBoundaryEdges.length : -1
        RepeatedPolygon.#reserve(8 + 4 * positions.length + 2 * (Math.max(linkCount, 0) + Math.max(boundaryLinkCount, 0)))
        const values = RepeatedPolygon.#values
        values[0] = boundaryCount
        values[1] = positions.length
        // An absent link list selects the closed loop and its own seed order, an empty one only the closed loop.
        values[2] = linkCount
        values[3] = boundaryLinkCount
        values[4] =
            (boundaryInsertionOrder === 'sum' ? 1 : 0) +
            (interiorInsertionOrder === 'sum' ? 2 : 0) +
            (options.applyReplayFrontierAdjust !== false ? 4 : 0) +
            (options.constraintEdgeOrderMode === 'boundary' ? 8 : 0)
        // LinkReplay gives every absent or nonfinite tolerance the same default.
        const tolerance = options.replaySquaredTolerance ?? options.geometryScale?.replaySquaredTolerance
        values[5] = Number.isFinite(tolerance) ? tolerance : -1
        // ReplayCircumcircleSelection reads a missing or invalid count as zero.
        values[6] = Number(circleCellCounts?.[0]) || 0
        values[7] = Number(circleCellCounts?.[1]) || 0
        let offset = 8
        for (let index = 0; index < positions.length; index++) {
            const uv = positions[index]
            const metric = geometryPositions[index]
            values[offset] = uv[0]
            values[offset + 1] = uv[1]
            values[offset + 2] = metric[0]
            values[offset + 3] = metric[1]
            offset += 4
        }
        offset = RepeatedPolygon.#encodeLinks(constraintEdges, linkCount, offset)
        offset = RepeatedPolygon.#encodeLinks(constraintBoundaryEdges, boundaryLinkCount, offset)
        return offset * 2
    }

    /**
     * Reports whether the frontier is triangulated by a caller-selected base instead of the node insertion.
     * @param {import('./types.mjs').ReplayPolygonOptions} options Triangulation options.
     * @returns {boolean} Whether other coordinates than the encoded ones enter the result.
     */
    static #hasSeparateBase(options) {
        return options.boundaryBaseMode === 'classifier_replay' || options.boundaryBaseMode === 'ordered_polygon'
    }

    /**
     * Appends the directed node pairs of one link list.
     * @param {number[][]|null|undefined} links Link list; an undefined entry is stored like an invalid pair, which the mesher skips.
     * @param {number} count Number of entries, or -1 without a list.
     * @param {number} offset First free value.
     * @returns {number} Next free value.
     */
    static #encodeLinks(links, count, offset) {
        const values = RepeatedPolygon.#values
        for (let index = 0; index < count; index++) {
            const link = links[index]
            values[offset] = Number(link?.[0])
            values[offset + 1] = Number(link?.[1])
            offset += 2
        }
        return offset
    }

    /**
     * Enlarges the encoding buffer when a polygon needs more room. Its previous content is not kept.
     * @param {number} count Required number of binary64 values.
     * @returns {void}
     */
    static #reserve(count) {
        if (RepeatedPolygon.#values.length < count) {
            RepeatedPolygon.#values = new Float64Array(2 * count)
            RepeatedPolygon.#words = new Int32Array(RepeatedPolygon.#values.buffer)
        }
    }

    /**
     * Compares the encoded polygon with this record bit by bit.
     * @param {number} length Number of words of the encoded polygon.
     * @returns {boolean} Whether both polygons have exactly the same input.
     */
    #hasInput(length) {
        const input = this.#input
        if (input.length !== length) {
            return false
        }
        const words = RepeatedPolygon.#words
        for (let index = 0; index < length; index++) {
            if (input[index] !== words[index]) {
                return false
            }
        }
        return true
    }

    /**
     * Returns the retained connectivity for another face.
     * @returns {{indices: number[], triangleOrders: number[]}|null} Independent copies, or null before the first triangulation.
     */
    read() {
        return this.#indices ? { indices: this.#indices.slice(), triangleOrders: this.#triangleOrders.slice() } : null
    }

    /**
     * Completes the record with the result of its polygon and puts it into the storage of the mesh operation.
     * @param {number[]} indices Flat node indices; copied because the face that receives them may edit them.
     * @param {number[]} triangleOrders Element IDs; copied for the same reason.
     * @returns {void}
     */
    retain(indices, triangleOrders) {
        const storage = PcurveCache.getPreparedTransferStorage()
        this.#indices = indices.slice()
        this.#triangleOrders = triangleOrders.slice()
        storage?.set(this.#key, this, this.#input.byteLength + 8 * (indices.length + triangleOrders.length) + 256)
    }
}
