// Next prime bucket count controls hash map allocation and iteration.
/** Retains hash map<int, T> bucket history for cavity-edge iteration. */
export class IntegerDataMap extends Map {
    static #MAP_PRIMES = [
        101, 1009, 2003, 5003, 10007, 20011, 37003, 57037, 65003, 100019, 209953, 472393, 995329, 2359297, 4478977, 9437185, 17915905, 35831809,
        71663617, 150994945, 301989889, 573308929, 1019215873, 2038431745
    ]

    #bucketCount = 10
    #buckets = null

    /**
     * Binds initial entries in source order, like successive Bind calls.
     * @param {object[]} [entries=[]] Entries used by the operation.
     */
    constructor(entries = []) {
        super()
        for (const [key, value] of entries) {
            this.set(key, value)
        }
    }

    /**
     * Returns the allocated bucket count.
     * @returns {number} Value.
     */
    get bucketCount() {
        return this.#bucketCount
    }

    /**
     * Binds an integer, growing before lookup exactly as hash table insertion does.
     * @param {number} key Key used by the operation.
     * @param {boolean} value Input value to evaluate or validate.
     * @returns {this} Value.
     */
    set(key, value) {
        if (this.size === 0 || this.size > this.#bucketCount) {
            this.resize(this.size)
        }
        if (this.#buckets && !this.has(key)) {
            const bucket = (key % this.#bucketCount) + 1
            const chain = this.#buckets.get(bucket) ?? []
            chain.unshift(key)
            this.#buckets.set(bucket, chain)
        }
        return super.set(key, value)
    }

    /**
     * Unbinds an integer without shrinking the bucket array.
     * @param {number} key Key used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    delete(key) {
        if (!super.delete(key)) {
            return false
        }
        if (!this.#buckets) {
            return true
        }
        const bucket = (key % this.#bucketCount) + 1
        const chain = this.#buckets.get(bucket)
        chain.splice(chain.indexOf(key), 1)
        if (chain.length === 0) {
            this.#buckets.delete(bucket)
        }
        return true
    }

    /**
     * Clears entries while retaining the allocated bucket capacity.
     * @returns {void}
     */
    clear() {
        super.clear()
        this.#buckets = null
    }

    /**
     * Rehashes old buckets upward, prepending each visited node as hash table resizing does.
     * @param {number} requestedCount Requested count used by the operation.
     * @returns {void}
     */
    resize(requestedCount) {
        const nextCount = IntegerDataMap.#MAP_PRIMES.find((prime) => prime > requestedCount) ?? requestedCount + 1
        if (nextCount <= this.#bucketCount) {
            return
        }
        if (this.size === 0) {
            this.#bucketCount = nextCount
            return
        }
        const buckets = new Map()
        for (const key of this.computedKeys()) {
            const bucket = (key % nextCount) + 1
            const chain = buckets.get(bucket) ?? []
            chain.unshift(key)
            buckets.set(bucket, chain)
        }
        this.#buckets = buckets
        this.#bucketCount = nextCount
    }

    /**
     * Enumerates ascending buckets and their newest-first node chains.
     * @returns {unknown} Value produced by the current operation.
     */
    computedKeys() {
        // Before the first nonempty rehash, Map's insertion order is enough
        // to recover newest-first bucket chains. Small cavities need no second
        // map or per-key chain allocations. A rehash materializes its history.
        if (!this.#buckets) {
            return this.#newestFirstKeysByBucket()
        }
        return [...this.#buckets.keys()].sort((left, right) => left - right).flatMap((bucket) => this.#buckets.get(bucket))
    }

    /**
     * Orders unrehashed keys by ascending bucket and newest binding first within each bucket.
     * This is the stable sort of the reversed insertion order by `key % bucketCount`. Cavity maps
     * hold a few links, so a stable insertion sort avoids the comparator-driven TimSort and its
     * spread/reverse copies. Keys whose bucket is not a number keep the original comparator sort.
     * @returns {unknown[]} Keys in hash map iterator order.
     */
    #newestFirstKeysByBucket() {
        const bucketCount = this.#bucketCount
        const keys = new Array(this.size)
        let count = 0
        for (const key of this.keys()) {
            if (Number.isNaN(key % bucketCount)) {
                return [...this.keys()].reverse().sort((left, right) => (left % bucketCount) - (right % bucketCount))
            }
            keys[count] = key
            count += 1
        }
        // Visit newest first and insert after every already placed key of a lower or equal bucket.
        const ordered = new Array(count)
        for (let source = count - 1, placed = 0; source >= 0; source -= 1, placed += 1) {
            const key = keys[source]
            const bucket = key % bucketCount
            let target = placed
            while (target > 0 && ordered[target - 1] % bucketCount > bucket) {
                ordered[target] = ordered[target - 1]
                target -= 1
            }
            ordered[target] = key
        }
        return ordered
    }

    /**
     * Reads values without discarding growth history, including transient cavity sizes.
     * @returns {unknown[][]} Value.
     */
    computedEntries() {
        return this.computedKeys().map((key) => [key, this.get(key)])
    }
}

/**
 * Reads a cavity map in traversal order, accepting ordinary maps at standalone call boundaries.
 * @param {Map<number, boolean>} map Map used by the operation.
 * @returns {unknown[][]} Value.
 */
export function integerDataMapEntries(map) {
    return (map instanceof IntegerDataMap ? map : new IntegerDataMap(map)).computedEntries()
}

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

/**
 * Finds the elements of a cavity in the order in which Delaunay node insertion deletes them.
 *
 * After every deletion the insertion rescans the list of the circles that contain the new node from its start. So it always takes the
 * first candidate that shares a link with the boundary. A deletion can only bring the links of the deleted element into the boundary,
 * and an index of the candidates by link leads from there to the next ones. The index holds the links that the elements themselves
 * store: in a damaged mesh a link does not list every element that uses it.
 */
export class CavityElements {
    // Last indexed use of each link by link ID, counted from the first use of the current cavity. Smaller numbers are older.
    #lastUses = new Int32Array(64)
    #firstUse = 1
    // Three uses for every element: the link, and the use of the same link before this one or -1.
    #links = new Int32Array(192)
    #earlierUses = new Int32Array(192)
    // Whether an element waits in #reached or is deleted.
    #isSettled = new Uint8Array(64)
    /** @type {number[]} */
    #triangleIds = []
    // Numbers of the elements that have shared a link with the boundary, the first one last.
    #reached = []
    #last = 0

    /**
     * Indexes the elements of a cavity.
     * @param {import('./types.mjs').ReplayMesh} state Private mesh with an `ElementDomain`.
     * @param {number} seedTriangleId Element that is deleted first.
     * @param {number[]} candidates Distinct live elements in selection order, which can include the seed. The list is kept until the
     * cavity is complete.
     * @returns {void}
     */
    begin(state, seedTriangleId, candidates) {
        this.#firstUse += 3 * (this.#triangleIds.length + 1)
        this.#triangleIds = candidates
        this.#reached.length = 0
        this.#last = 0
        this.#reserve(candidates.length + 1, state.nextLinkId)
        // The seed has the number 0, a candidate the one after its index.
        this.#hold(state.triangles, seedTriangleId, 0)
        this.#isSettled[0] = 1
        for (let index = 0; index < candidates.length; index++) {
            this.#hold(state.triangles, candidates[index], index + 1)
            this.#isSettled[index + 1] = candidates[index] === seedTriangleId ? 1 : 0
        }
    }

    /**
     * Takes the element that is deleted after the last one.
     * @param {CavityEdges} edges Cavity boundary after the last deletion.
     * @returns {number} Live element, or 0 when the cavity is complete.
     */
    next(edges) {
        const links = this.#links
        for (let use = this.#last * 3, end = use + 3; use < end; use++) {
            if (edges.has(links[use])) {
                this.#reach(links[use])
            }
        }
        while (this.#reached.length > 0) {
            const element = this.#reached.pop()
            const use = element * 3
            if (edges.has(links[use]) || edges.has(links[use + 1]) || edges.has(links[use + 2])) {
                this.#last = element
                return this.#triangleIds[element - 1]
            }
            // A third user of its link has taken the link out of the boundary again.
            this.#isSettled[element] = 0
        }
        return 0
    }

    /**
     * Makes room for a cavity.
     * @param {number} count Number of elements.
     * @param {number} linkLimit Number above every link ID.
     * @returns {void}
     */
    #reserve(count, linkLimit) {
        if (count > this.#isSettled.length) {
            const length = Math.max(count, 2 * this.#isSettled.length)
            this.#links = new Int32Array(3 * length)
            this.#earlierUses = new Int32Array(3 * length)
            this.#isSettled = new Uint8Array(length)
        }
        if (linkLimit > this.#lastUses.length || this.#firstUse > 0x7fffffff - 3 * count) {
            this.#lastUses = new Int32Array(Math.max(linkLimit, linkLimit > this.#lastUses.length ? 2 * this.#lastUses.length : 0))
            this.#firstUse = 1
        }
    }

    /**
     * Indexes the links of an element.
     * @param {import('./element-domain.mjs').ElementDomain} domain Elements of the mesh.
     * @param {number} triangleId Live element.
     * @param {number} element Number of the element in the cavity.
     * @returns {void}
     */
    #hold(domain, triangleId, element) {
        const page = domain.page(triangleId)
        // An element that has been handed out as a record lists its links there.
        const infos = page ?? domain.get(triangleId).edgeIds
        const offset = page === null ? 0 : (triangleId & 63) * 3
        for (let side = 0; side < 3; side++) {
            const linkId = Math.abs(infos[offset + side])
            const use = 3 * element + side
            this.#links[use] = linkId
            this.#earlierUses[use] = this.#lastUses[linkId] - this.#firstUse
            this.#lastUses[linkId] = this.#firstUse + use
        }
    }

    /**
     * Notes the candidates that use a link of the boundary.
     * @param {number} linkId Positive link ID.
     * @returns {void}
     */
    #reach(linkId) {
        const reached = this.#reached
        for (let use = this.#lastUses[linkId] - this.#firstUse; use >= 0; use = this.#earlierUses[use]) {
            const element = Math.trunc(use / 3)
            if (this.#isSettled[element] === 1) {
                continue
            }
            this.#isSettled[element] = 1
            let slot = reached.length
            while (slot > 0 && reached[slot - 1] < element) {
                reached[slot] = reached[slot - 1]
                slot--
            }
            reached[slot] = element
        }
    }
}
