/** Indexes and compares retained B-spline interpolation factor inputs with a requested system. */
export class InterpolationFactorInputs {
    static #numberStorage = new DataView(new ArrayBuffer(8))

    /**
     * Hashes the numeric inputs of a B-spline interpolation system. Every hit is verified with Object.is, including signed zero.
     * @param {number[][]} arrays Private interpolation inputs.
     * @returns {string|null} Operation-local bucket key, or null for non-finite inputs.
     */
    static hash(arrays) {
        const storage = InterpolationFactorInputs.#numberStorage
        let hash = 2166136261
        for (let arrayIndex = 0; arrayIndex < arrays.length; arrayIndex += 1) {
            const array = arrays[arrayIndex]
            hash = Math.imul(hash ^ array.length, 16777619)
            for (let index = 0; index < array.length; index += 1) {
                const value = array[index]
                if (!Number.isFinite(value)) {
                    return null
                }
                storage.setFloat64(0, value, false)
                hash = Math.imul(hash ^ storage.getUint32(0, false), 16777619)
                hash = Math.imul(hash ^ storage.getUint32(4, false), 16777619)
            }
        }
        return `interpolation-factor-hash:${hash >>> 0}`
    }

    /**
     * Verifies one hash-bucket candidate against the requested interpolation inputs.
     * Retained inputs are slices of arrays whose every index read as a finite number
     * while hashing, so they are dense and an index loop visits every stored value.
     * Object.is keeps signed zeros distinct, as the factored matrix depends on them.
     * @param {number[][]} retained Private input snapshots of a stored factor, in key order; read only.
     * @param {number[][]} requested Requested inputs in the same order; read only.
     * @returns {boolean} Whether every array has the same length and identical values.
     */
    static matches(retained, requested) {
        for (let arrayIndex = 0; arrayIndex < retained.length; arrayIndex += 1) {
            const values = retained[arrayIndex]
            const candidate = requested[arrayIndex]
            if (values.length !== candidate.length) {
                return false
            }
            for (let offset = 0; offset < values.length; offset += 1) {
                if (!Object.is(values[offset], candidate[offset])) {
                    return false
                }
            }
        }
        return true
    }
}

/**
 * Keeps the most recently used values within a number of estimated bytes, so that small values can share the same budget.
 * Stored pcurves and the workspaces of point projections use it. The default limit of 64 MiB is independent of the meshing precision.
 *
 * A linked list holds the order of use. Moving a key to the end of a `Map` by deleting and adding it would leave a deleted
 * place in its hash chain, and each read would then cost more with every other entry of the map.
 */
export class PcurveRetentionCache {
    #entries = new Map()
    #bytes = 0
    #limit
    #first = null
    #last = null

    /**
     * Creates an empty cache.
     * @param {number} [byteLimit=67108864] Maximum estimated retained storage in bytes.
     */
    constructor(byteLimit = 64 * 1024 * 1024) {
        this.#limit = byteLimit
    }

    /**
     * Returns retained data and promotes it without deleting and reinserting its Map slot.
     * @param {unknown} key Key used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    get(key) {
        const entry = this.#entries.get(key)
        if (!entry) {
            return undefined
        }
        if (entry !== this.#last) {
            this.#unlink(entry)
            this.#append(entry)
        }
        return entry.value
    }

    /**
     * Retains private scratch, evicting only enough older entries to respect the storage budget.
     * @param {unknown} key Operation-local lookup key.
     * @param {unknown} value Retained private data.
     * @param {number} bytes Estimated storage.
     * @param {function()|null} [onEvict=null] Removes associated lookup state on eviction or replacement.
     * @returns {boolean} Whether the entry fit in the cache.
     */
    set(key, value, bytes, onEvict = null) {
        if (bytes > this.#limit) {
            return false
        }
        let entry = this.#entries.get(key)
        if (entry) {
            entry.onEvict?.()
            this.#bytes -= entry.bytes
            this.#unlink(entry)
        }
        while (this.#bytes + bytes > this.#limit && this.#first) {
            const oldest = this.#first
            this.#unlink(oldest)
            this.#entries.delete(oldest.key)
            this.#bytes -= oldest.bytes
            oldest.onEvict?.()
        }
        if (!entry) {
            entry = { key, value, bytes, previous: null, next: null }
        } else {
            entry.value = value
            entry.bytes = bytes
        }
        entry.onEvict = onEvict
        this.#entries.set(key, entry)
        this.#append(entry)
        this.#bytes += bytes
        return true
    }

    /**
     * Removes a live entry from the recency list without changing its lookup or byte accounting.
     * @param {object} entry Entry selected from the current index or cache with `previous`, `next`.
     * @returns {void}
     */
    #unlink(entry) {
        if (entry.previous) {
            entry.previous.next = entry.next
        } else {
            this.#first = entry.next
        }
        if (entry.next) {
            entry.next.previous = entry.previous
        } else {
            this.#last = entry.previous
        }
    }

    /**
     * Appends an unlinked entry as most recently used; the entry allowance includes these links.
     * @param {object} entry Entry selected from the current index or cache with `previous`, `next`.
     * @returns {void}
     */
    #append(entry) {
        entry.previous = this.#last
        entry.next = null
        if (this.#last) {
            this.#last.next = entry
        } else {
            this.#first = entry
        }
        this.#last = entry
    }
}
