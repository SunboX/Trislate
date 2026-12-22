import { IntegerDataMap } from './integer-data-map.mjs'

/**
 * Indexes physical link slots directly until a resize would rehash the
 * occupied buckets. The insertion sequence suffices to reconstruct the first
 * 101 newest-first chains. Later growth is delegated to the full hash map.
 */
export class CavityEdges {
    // The first insertion allocates this many buckets.
    static #FIRST_BUCKET_COUNT = 101
    // Larger keys would make the direct slot buffer impractically long; they use the full hash map.
    static #MAX_SLOT = 2 ** 24
    // Scratch bucket numbers of the links ordered so far by computedInfos.
    static #orderedBuckets = new Int32Array(CavityEdges.#FIRST_BUCKET_COUNT + 1)
    /** @type {WeakMap<object, CavityEdges>} */
    static #workspaces = new WeakMap()

    #busy = false
    // One-based position in #keys by link ID, 0 while the link is not bound.
    #slots = new Int32Array(64)
    /** @type {number[]} */
    #keys = []
    // The logical end includes unbound entries. Resetting it reuses the allocation across
    // Delaunay insertion cavities while preserving the order of insertions and removals.
    #used = 0
    // The table grows on the following insertion, so direct mode allows at most 102 entries.
    #active = 0
    /** @type {IntegerDataMap|null} */
    #large = null

    /**
     * Borrows the transient edge map used while deleting a Delaunay insertion cavity.
     * Nested operations receive independent workspaces while the shared map is in use.
     *
     * @param {object} state Replay state whose edge slots the workspace indexes.
     * @returns {CavityEdges} Workspace the caller must release after use.
     */
    static acquire(state) {
        let edges = CavityEdges.#workspaces.get(state)
        if (!edges) {
            edges = new CavityEdges()
            CavityEdges.#workspaces.set(state, edges)
        }
        if (edges.#busy) {
            edges = new CavityEdges()
        }
        edges.#busy = true
        return edges
    }

    /**
     * Checks membership by the physical link slot.
     * @param {unknown} key Physical link ID, or the original key of a caller-edited replay graph.
     * @returns {boolean} Whether the key is present in the current cavity.
     */
    has(key) {
        return this.#large ? this.#large.has(key) : typeof key === 'number' && this.#slots[key] > 0
    }

    /**
     * Checks membership of a link given as the signed info an element stores.
     * @param {number} info Nonzero signed link ID.
     * @returns {boolean} Whether the link is bound, in either orientation.
     */
    hasInfo(info) {
        const key = info > 0 ? info : -info
        return this.#large === null ? this.#slots[key] > 0 : this.#large.has(key)
    }

    /**
     * Toggles membership and reports whether the physical link became internal.
     * @param {unknown} key Physical link ID, or the original key of a caller-edited replay graph.
     * @param {unknown} positive Edge orientation, or the unmodified orientation value from a caller-edited graph.
     * @returns {boolean} True if an existing binding was removed, false if a new binding was inserted.
     */
    toggle(key, positive) {
        // A standalone replay graph may have been edited by its caller. Preserve
        // the original Map values and keys if they are not physical links.
        if (!this.#large && (!Number.isInteger(key) || key < 1 || key > CavityEdges.#MAX_SLOT || typeof positive !== 'boolean')) {
            this.#enlarge()
        }
        return this.#large ? this.#toggleLarge(key, positive) : this.toggleInfo(positive ? key : -key)
    }

    /**
     * Performs the toggle for a link of an indexed graph, given as the signed info an element stores.
     * @param {number} info Link ID, negative for a reversed use; a nonzero integer within the physical slot range.
     * @returns {boolean} True if an existing binding was removed, false if a new binding was inserted.
     */
    toggleInfo(info) {
        const key = info > 0 ? info : -info
        if (this.#large !== null || this.#active > CavityEdges.#FIRST_BUCKET_COUNT) {
            if (this.#large === null) {
                this.#enlarge()
            }
            return this.#toggleLarge(key, info > 0)
        }
        if (key >= this.#slots.length) {
            const slots = new Int32Array(Math.max(key + 1, this.#slots.length * 2))
            slots.set(this.#slots)
            this.#slots = slots
        }
        const slot = this.#slots[key]
        if (slot !== 0) {
            this.#slots[key] = 0
            this.#keys[slot - 1] = 0
            this.#active--
            return true
        }
        this.#keys[this.#used++] = info
        this.#slots[key] = this.#used
        this.#active++
        return false
    }

    /**
     * Snapshots the surviving link IDs and orientations in hash map iterator order.
     * @returns {Array<[unknown, unknown]>} Independent key/orientation pairs in ascending bucket order, newest binding first per bucket.
     * Ordinary replay produces numeric IDs and boolean orientations. Edited graphs retain their original keys and values.
     */
    computedEntries() {
        if (this.#large) {
            return this.#large.computedEntries()
        }
        return this.computedInfos().map((info) => [Math.abs(info), info > 0])
    }

    /**
     * Snapshots the surviving links as signed link infos in hash map iterator order.
     * Only physical-slot mode has an exact signed form; an edited graph's keys and values may not.
     * @returns {number[]|null} Independent signed infos (positive for a forward binding), ordered like
     * `computedEntries()`, or null when the workspace holds caller-edited keys and only `computedEntries()` applies.
     */
    computedInfos() {
        if (this.#large) {
            return null
        }
        // Hash map insertion prepends to its bucket, so the order is ascending by bucket and
        // newest first within one. A cavity has few links: insert them newest first behind every link of
        // the same or a lower bucket.
        const keys = this.#keys
        const buckets = CavityEdges.#orderedBuckets
        const infos = []
        for (let slot = this.#used - 1; slot >= 0; slot--) {
            const info = keys[slot]
            if (info === 0) {
                continue
            }
            const bucket = (info > 0 ? info : -info) % CavityEdges.#FIRST_BUCKET_COUNT
            let position = infos.length
            infos.push(info)
            while (position > 0 && buckets[position - 1] > bucket) {
                infos[position] = infos[position - 1]
                buckets[position] = buckets[position - 1]
                position--
            }
            infos[position] = info
            buckets[position] = bucket
        }
        return infos
    }

    /**
     * Releases the transient map, keeping the direct slot buffer for the next insertion.
     * @returns {void}
     */
    release() {
        for (let i = 0; i < this.#used; i++) {
            const info = this.#keys[i]
            if (info !== 0) {
                this.#slots[info > 0 ? info : -info] = 0
            }
        }
        this.#used = 0
        this.#active = 0
        this.#large = null
        this.#busy = false
    }

    /**
     * Moves the surviving bindings into the full hash map, in binding order, before its first growth.
     * @returns {void}
     */
    #enlarge() {
        this.#large = new IntegerDataMap()
        for (let i = 0; i < this.#used; i++) {
            const info = this.#keys[i]
            if (info !== 0) {
                this.#large.set(Math.abs(info), info > 0)
            }
        }
    }

    /**
     * Toggles membership in the full hash map. Insertion can trigger rehashing even for an existing key.
     * @param {unknown} key Link key.
     * @param {unknown} positive Orientation value.
     * @returns {boolean} True if an existing binding was removed, false if a new binding was inserted.
     */
    #toggleLarge(key, positive) {
        const present = this.#large.has(key)
        this.#large.set(key, positive)
        if (present) {
            this.#large.delete(key)
        }
        return present
    }
}
