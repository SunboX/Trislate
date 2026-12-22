/**
 * Keeps the diagnostic string-key Map while addressing integer cells directly.
 * Spatial grid hashes integer coordinates. Packing is used only where
 * IEEE safe integers prove that every cell has a distinct key; other cells keep
 * the ordinary string path. Lists and iteration retain their original ownership.
 */
export class CircleCellMap extends Map {
    #minU
    #maxU
    #minV
    #maxV
    #width
    // Packed IDs can exceed the maximum array index. A prototype-free sparse table also
    // handles those frames and allocates no storage for untouched cells.
    #index = Object.create(null)

    /**
     * Initializes an optional exact numeric cell frame and existing shared lists.
     * @param {number} minU Lowest U cell index.
     * @param {number} maxU Highest U cell index.
     * @param {number} minV Lowest V cell index.
     * @param {number} maxV Highest V cell index.
     * @param {Iterable<[string, number[]]>|null} [entries=null] Optional entries sharing the initial per-cell ID lists.
     */
    constructor(minU, maxU, minV, maxV, entries = null) {
        super()
        const width = maxU - minU + 1
        const height = maxV - minV + 1
        const safe = [minU, maxU, minV, maxV, width, height, width * height].every(Number.isSafeInteger) && width > 0 && height > 0
        this.#minU = minU
        this.#maxU = maxU
        this.#minV = minV
        this.#maxV = maxV
        this.#width = safe ? width : 0
        for (const [key, value] of entries ?? []) {
            this.set(key, value)
        }
    }

    /**
     * Returns a collision-free packed index, or null outside the safe frame.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {number|null} Collision-free integer address, or null if the ordinary Map must be used.
     */
    #packed(u, v) {
        if (
            !this.#width ||
            !Number.isSafeInteger(u) ||
            !Number.isSafeInteger(v) ||
            u < this.#minU ||
            u > this.#maxU ||
            v < this.#minV ||
            v > this.#maxV
        ) {
            return null
        }
        return u - this.#minU + (v - this.#minV) * this.#width
    }

    /**
     * Decodes only canonical public string keys; all other Map keys remain valid.
     * @param {unknown} key Public Map key, potentially outside the private numeric frame.
     * @returns {number|null} Collision-free integer address, or null if the ordinary Map must be used.
     */
    #decode(key) {
        if (typeof key !== 'string') {
            return null
        }
        const comma = key.indexOf(',')
        if (comma < 0) {
            return null
        }
        const u = Number(key.slice(0, comma))
        const v = Number(key.slice(comma + 1))
        if (`${u},${v}` !== key) {
            return null
        }
        return this.#packed(u, v)
    }

    /**
     * Appends an element to an inclusive rectangle of unshared cell lists in grid cell insertion order order.
     * @param {number} minU First U index (signed 32-bit).
     * @param {number} maxU Last U index (signed 32-bit).
     * @param {number} minV First V index (signed 32-bit).
     * @param {number} maxV Last V index (signed 32-bit).
     * @param {number} id Triangle to register in each list.
     * @returns {boolean} Whether the packed frame covered the rectangle. False leaves every list untouched.
     */
    appendRange(minU, maxU, minV, maxV, id) {
        const width = this.#width
        let row = this.#packed(minU, minV)
        if (row === null || this.#packed(maxU, maxV) === null) {
            return false
        }
        // The solver cells form consecutive rows. Checking both bounds once suffices for every address between them.
        const index = this.#index
        for (let v = minV; v <= maxV; v++) {
            let slot = row
            for (let u = minU; u <= maxU; u++) {
                const list = index[slot]
                if (list) {
                    list.push(id)
                } else {
                    this.setAt(u, v, [id])
                }
                slot++
            }
            row += width
        }
        return true
    }

    /**
     * Reads a list without allocating a string for an indexed integer cell.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {number[]|undefined} Registered list of triangle IDs, or undefined if the cell is empty.
     */
    getAt(u, v) {
        const packed = this.#packed(u, v)
        return packed === null ? super.get(`${u},${v}`) : this.#index[packed]
    }

    /**
     * Returns the canonical key for a diagnostic or shared cell list.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @returns {string} Canonical public Map key for this cell.
     */
    keyAt(u, v) {
        return `${u},${v}`
    }

    /**
     * Replaces one list while retaining ordinary Map and clone semantics.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number} v V coordinate in the surface parameter space.
     * @param {number[]} value Shared triangle list for this cell.
     * @returns {this} This cell map.
     */
    setAt(u, v, value) {
        const packed = this.#packed(u, v)
        const key = `${u},${v}`
        super.set(key, value)
        if (packed !== null) {
            this.#index[packed] = value
        }
        return this
    }

    /**
     * Synchronizes public string-key mutations with the private integer index.
     * @param {unknown} key Public Map key.
     * @param {number[]} value Shared triangle list for this cell.
     * @returns {this} This cell map.
     */
    set(key, value) {
        const packed = this.#decode(key)
        super.set(key, value)
        if (packed !== null) {
            this.#index[packed] = value
        }
        return this
    }

    /**
     * Deletes public and indexed references to the same list.
     * @param {unknown} key Public Map key.
     * @returns {boolean} Whether the key was registered.
     */
    delete(key) {
        const packed = this.#decode(key)
        if (packed !== null) {
            delete this.#index[packed]
        }
        return super.delete(key)
    }

    /**
     * Clears both representations without changing the configured integer frame.
     * @returns {void}
     */
    clear() {
        super.clear()
        this.#index = Object.create(null)
    }
}
