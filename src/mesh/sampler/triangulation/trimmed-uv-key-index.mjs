import { TriangleRefinement } from './triangle-refinement.mjs'

/**
 * Answers `trimmedUvKey` membership over a node set without formatting every node.
 *
 * It behaves like a Set built from the keys of the frontier prefix and of every node referenced by the
 * index buffer, plus the keys added later. `TriangleRefinement.trimmedUvKey` prints each coordinate with
 * toFixed(12): below 1e21 that is the multiple of 1e-12 nearest to the value, from 1e21 on the shortest
 * round-trip string, so two coordinates that print alike lie within 1e-12 of each other. Scaling by 2^20 is
 * exact, so such coordinates fall in the same or adjacent cells of width 2^-20. Nodes are chained by cell;
 * a query formats only the nodes of the nine cells around the queried UV and compares the strings exactly.
 * Nodes with a coordinate that is not finite, or that overflows when scaled, are formatted up front: only
 * a queried UV of the same kind can print like them, and such a UV is answered from those keys alone.
 */
export class TrimmedUvKeyIndex {
    // Power-of-two cell scale; multiplying by it is exact for every finite double that does not overflow.
    static #SCALE = 2 ** 20

    /** @type {number[][]} */
    #positions
    /** @type {Int32Array} First chained node per bucket, or -1. */
    #heads
    /** @type {Int32Array} Next chained node in the same bucket, or -1. */
    #next
    #mask
    /** @type {Set<string>} Keys of nodes without a finite cell, and every added key. */
    #exact = new Set()

    /**
     * Indexes the frontier prefix and the nodes referenced by a triangulation.
     * @param {number[][]} positions Node UVs; read again by later queries, so the caller keeps them unchanged.
     * @param {number} boundaryCount Frontier prefix that is always included.
     * @param {Iterable<number>} indices Index buffer whose nodes are included; values outside the node range are ignored.
     */
    constructor(positions, boundaryCount, indices) {
        this.#positions = positions
        const active = new Uint8Array(positions.length)
        for (const index of indices) {
            active[index] = 1
        }
        let buckets = 16
        while (buckets < positions.length) {
            buckets *= 2
        }
        this.#heads = new Int32Array(buckets).fill(-1)
        this.#next = new Int32Array(positions.length)
        this.#mask = buckets - 1
        for (let index = 0; index < positions.length; index += 1) {
            if (index >= boundaryCount && !active[index]) {
                continue
            }
            const uv = positions[index]
            const cellU = Math.floor(Number(uv[0]) * TrimmedUvKeyIndex.#SCALE)
            const cellV = Math.floor(Number(uv[1]) * TrimmedUvKeyIndex.#SCALE)
            if (!Number.isFinite(cellU) || !Number.isFinite(cellV)) {
                this.#exact.add(TriangleRefinement.trimmedUvKey(uv))
                continue
            }
            const bucket = TrimmedUvKeyIndex.#bucket(cellU, cellV) & this.#mask
            this.#next[index] = this.#heads[bucket]
            this.#heads[bucket] = index
        }
    }

    /**
     * Adds a key, as `Set.prototype.add` would.
     * @param {string} key Key from `TriangleRefinement.trimmedUvKey`.
     * @returns {void}
     */
    add(key) {
        this.#exact.add(key)
    }

    /**
     * Reports whether a key is a member.
     * @param {string} key `TriangleRefinement.trimmedUvKey(uv)`.
     * @param {number[]} uv Coordinates the key was formatted from.
     * @returns {boolean} Whether an indexed node or an added key has this key.
     */
    has(key, uv) {
        if (this.#exact.has(key)) {
            return true
        }
        const cellU = Math.floor(Number(uv[0]) * TrimmedUvKeyIndex.#SCALE)
        const cellV = Math.floor(Number(uv[1]) * TrimmedUvKeyIndex.#SCALE)
        if (!Number.isFinite(cellU) || !Number.isFinite(cellV)) {
            return false
        }
        for (let offsetV = -1; offsetV <= 1; offsetV += 1) {
            for (let offsetU = -1; offsetU <= 1; offsetU += 1) {
                if (this.#cellHas(key, cellU + offsetU, cellV + offsetV)) {
                    return true
                }
            }
        }
        return false
    }

    /**
     * Compares the key of every node chained in one cell.
     * @param {string} key Queried key.
     * @param {number} cellU Integral U cell.
     * @param {number} cellV Integral V cell.
     * @returns {boolean} Whether a node of that cell has the key.
     */
    #cellHas(key, cellU, cellV) {
        const positions = this.#positions
        for (let index = this.#heads[TrimmedUvKeyIndex.#bucket(cellU, cellV) & this.#mask]; index >= 0; index = this.#next[index]) {
            const uv = positions[index]
            if (
                Math.floor(Number(uv[0]) * TrimmedUvKeyIndex.#SCALE) === cellU &&
                Math.floor(Number(uv[1]) * TrimmedUvKeyIndex.#SCALE) === cellV &&
                TriangleRefinement.trimmedUvKey(uv) === key
            ) {
                return true
            }
        }
        return false
    }

    /**
     * Hashes an integral cell pair; equal cells always hash alike.
     * @param {number} cellU Integral U cell, possibly beyond the int32 range.
     * @param {number} cellV Integral V cell.
     * @returns {number} Non-negative 31-bit hash.
     */
    static #bucket(cellU, cellV) {
        // ToInt32 keeps the low 32 bits of an integral double, which is enough for a bucket index.
        const hash = Math.imul(cellU | 0, 0x9e3779b1) ^ Math.imul(cellV | 0, 0x85ebca77)
        return (hash ^ (hash >>> 15)) & 0x7fffffff
    }
}
