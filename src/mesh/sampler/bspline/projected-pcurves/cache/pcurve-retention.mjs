/**
 * Limits pcurve storage by estimated bytes so small curves can share the same budget.
 * The default 64 MiB limit matches the extrema workspace cache and governs memory
 * use independently of meshing precision.
 */
export class PcurveRetentionCache {
    #entries = new Map()
    #bytes = 0
    #limit
    #first = null
    #last = null

    /**
     * Creates a cache for one projection operation.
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
