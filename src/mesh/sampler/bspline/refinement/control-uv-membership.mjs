import { TriangleRefinement } from '../../triangulation/triangle-refinement.mjs'

/**
 * Collects the 12-decimal UV keys of exactly those nodes whose key can equal a candidate's key.
 *
 * `TriangleRefinement.trimmedUvKey` prints each coordinate with toFixed(12). Below 1e21 that picks the
 * multiple of 1e-12 nearest to the value, so two values with the same printed coordinate lie within
 * 1e-12 of each other; from 1e21 on toFixed prints the shortest round-trip string, which only equal
 * values share. A node can therefore share a candidate's key only when each of its coordinates lies
 * within 1e-12 of that candidate's coordinate. The filter scales coordinates by 2^20, which is exact, so
 * two such coordinates fall in the same or adjacent cells of width 2^-20 (about 9.5e-7); a bitmap marks
 * every candidate cell together with both neighbours. Only nodes in a marked U cell and a marked V cell
 * are formatted. Hashing cells into the bitmap can only add nodes, never drop one, and exact string
 * equality stays authoritative, so `has` answers every candidate key as on the keys of all nodes.
 * The cell width derives only from toFixed(12)'s bin width; it changes no meshing tolerance.
 */
export class CandidateUvKeys {
    // Power-of-two cell scale: multiplying by it is exact for every finite double that does not overflow.
    static #SCALE = 2 ** 20
    // Bitmap slots per coordinate; a power of two so the slot is the cell modulo the slot count.
    static #SLOTS = 2 ** 16
    static #uCells = new Uint8Array(CandidateUvKeys.#SLOTS / 8)
    static #vCells = new Uint8Array(CandidateUvKeys.#SLOTS / 8)

    /**
     * Collects active node keys that can equal a candidate's existing 12-decimal UV key.
     * Nodes are active when they belong to the frontier prefix or a live triangle.
     * @param {number[][]} positions Existing insertion-space UVs.
     * @param {number} boundaryCount Always-active frontier prefix.
     * @param {number[]} indices Live triangle connectivity.
     * @param {number[][]} candidates UVs whose membership will be queried.
     * @param {function(number[]): string} [keyOf=TriangleRefinement.trimmedUvKey] Key formatter; a caller may pass one
     * that returns cached strings, as long as it returns the same `trimmedUvKey` value for every UV.
     * @returns {Set<string>} Relevant active UV keys.
     */
    static active(positions, boundaryCount, indices, candidates, keyOf = TriangleRefinement.trimmedUvKey) {
        const keys = new Set()
        if (candidates.length === 0) {
            return keys
        }
        const filtered = CandidateUvKeys.#mark(candidates)
        // Interior nodes near a candidate are few; their activity is decided by one scan of the connectivity
        // instead of a set of every index. Pending nodes are flagged by node index, so the scan reads one typed
        // element per index; it ends once every pending node has been seen.
        let pending = null
        let pendingCount = 0
        for (let index = 0; index < positions.length; index += 1) {
            const uv = positions[index]
            if (filtered && !CandidateUvKeys.#marked(uv)) {
                continue
            }
            if (index < boundaryCount) {
                keys.add(keyOf(uv))
            } else {
                pending ??= new Uint8Array(positions.length)
                pending[index] = 1
                pendingCount += 1
            }
        }
        if (filtered) {
            CandidateUvKeys.#unmark(candidates)
        }
        for (let offset = 0; offset < indices.length && pendingCount !== 0; offset += 1) {
            const index = indices[offset]
            // Connectivity holds integral node indices; one outside the node range reads undefined and is skipped.
            if (pending[index] === 1) {
                keys.add(keyOf(positions[index]))
                pending[index] = 0
                pendingCount -= 1
            }
        }
        return keys
    }

    /**
     * Collects the keys of all nodes that can equal a candidate's 12-decimal UV key.
     * @param {number[][]} positions Node UVs.
     * @param {number[][]} candidates UVs whose membership will be queried.
     * @param {function(number[]): string} [keyOf=TriangleRefinement.trimmedUvKey] Key formatter with the contract of `active`.
     * @returns {Set<string>} Relevant node UV keys.
     */
    static all(positions, candidates, keyOf = TriangleRefinement.trimmedUvKey) {
        const keys = new Set()
        if (candidates.length === 0) {
            return keys
        }
        const filtered = CandidateUvKeys.#mark(candidates)
        for (let index = 0; index < positions.length; index += 1) {
            const uv = positions[index]
            if (!filtered || CandidateUvKeys.#marked(uv)) {
                keys.add(keyOf(uv))
            }
        }
        if (filtered) {
            CandidateUvKeys.#unmark(candidates)
        }
        return keys
    }

    /**
     * Marks the cells of every candidate and both neighbours of each.
     * @param {number[][]} candidates Candidate UVs.
     * @returns {boolean} Whether the bitmaps are valid; false leaves them clear and asks the caller to keep every node,
     * because a candidate coordinate is not finite or overflows when scaled.
     */
    static #mark(candidates) {
        for (const uv of candidates) {
            if (!CandidateUvKeys.#scalable(uv[0]) || !CandidateUvKeys.#scalable(uv[1])) {
                return false
            }
        }
        for (const uv of candidates) {
            CandidateUvKeys.#markCell(CandidateUvKeys.#uCells, Math.floor(uv[0] * CandidateUvKeys.#SCALE))
            CandidateUvKeys.#markCell(CandidateUvKeys.#vCells, Math.floor(uv[1] * CandidateUvKeys.#SCALE))
        }
        return true
    }

    /**
     * Clears both bitmaps after a marked collection.
     * @param {number[][]} candidates Candidate UVs passed to the matching #mark call.
     * @returns {void}
     */
    static #unmark(candidates) {
        if (candidates.length * 6 > CandidateUvKeys.#uCells.length) {
            CandidateUvKeys.#uCells.fill(0)
            CandidateUvKeys.#vCells.fill(0)
            return
        }
        for (const uv of candidates) {
            CandidateUvKeys.#clearCell(CandidateUvKeys.#uCells, Math.floor(uv[0] * CandidateUvKeys.#SCALE))
            CandidateUvKeys.#clearCell(CandidateUvKeys.#vCells, Math.floor(uv[1] * CandidateUvKeys.#SCALE))
        }
    }

    /**
     * Reports whether a node lies in a marked U cell and a marked V cell.
     * A NaN or infinite node coordinate has no slot and is not marked: it cannot print like a finite candidate.
     * @param {number[]} uv Node UV.
     * @returns {boolean} Whether the node may share a candidate key.
     */
    static #marked(uv) {
        return (
            CandidateUvKeys.#cellMarked(CandidateUvKeys.#uCells, Math.floor(uv[0] * CandidateUvKeys.#SCALE)) &&
            CandidateUvKeys.#cellMarked(CandidateUvKeys.#vCells, Math.floor(uv[1] * CandidateUvKeys.#SCALE))
        )
    }

    /**
     * Reports whether a candidate coordinate can be scaled into a finite cell.
     * @param {unknown} value Candidate coordinate.
     * @returns {boolean} Whether the value and its scaled value are finite numbers.
     */
    static #scalable(value) {
        return Number.isFinite(value) && Number.isFinite(value * CandidateUvKeys.#SCALE)
    }

    /**
     * Maps an integral cell to its bitmap slot.
     * @param {number} cell Integral cell index, possibly beyond the int32 range.
     * @returns {number} Slot in [0, #SLOTS), or NaN for a non-finite cell.
     */
    static #slot(cell) {
        // The remainder of an integral double by a power of two is exact.
        const slot = cell % CandidateUvKeys.#SLOTS
        return slot < 0 ? slot + CandidateUvKeys.#SLOTS : slot
    }

    /**
     * Sets the bits of a candidate cell and both neighbours.
     * @param {Uint8Array} cells Bitmap of one coordinate.
     * @param {number} cell Integral candidate cell.
     * @returns {void}
     */
    static #markCell(cells, cell) {
        for (let offset = -1; offset <= 1; offset += 1) {
            const slot = CandidateUvKeys.#slot(cell + offset) | 0
            cells[slot >>> 3] |= 1 << (slot & 7)
        }
    }

    /**
     * Clears the bytes holding the bits of a candidate cell and both neighbours.
     * @param {Uint8Array} cells Bitmap of one coordinate.
     * @param {number} cell Integral candidate cell.
     * @returns {void}
     */
    static #clearCell(cells, cell) {
        for (let offset = -1; offset <= 1; offset += 1) {
            cells[(CandidateUvKeys.#slot(cell + offset) | 0) >>> 3] = 0
        }
    }

    /**
     * Reads the bit of one node cell.
     * @param {Uint8Array} cells Bitmap of one coordinate.
     * @param {number} cell Integral node cell, or NaN or an infinity.
     * @returns {boolean} Whether the cell is marked; false for a non-finite cell.
     */
    static #cellMarked(cells, cell) {
        if (!Number.isFinite(cell)) {
            return false
        }
        const slot = CandidateUvKeys.#slot(cell) | 0
        return (cells[slot >>> 3] & (1 << (slot & 7))) !== 0
    }
}
