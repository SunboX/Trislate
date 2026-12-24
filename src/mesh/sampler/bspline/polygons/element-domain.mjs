import { PackedKeys, PackedMap, IndexedLinkMap } from './packed-tables.mjs'

/** @import { ReplayTriangle, ReplayCleanupTracker, ReplayLink } from './types.mjs' */

/**
 * Stores the oriented links of triangles appended to the private Delaunay mesh.
 *
 * Signed links occupy Int32Array pages of 64 elements. A bit per ID records active triangles.
 * While every ID is below the first prime bucket count times 32, each packed block owns its bucket and
 * the order is ascending. Afterwards a PackedKeys copy continues the bucket and rehash
 * history that a published PackedMap would have accumulated, so the domain never has to publish
 * for size alone.
 *
 * The JavaScript Map order seen through `keys`, `values`, `entries` and `forEach` is ascending ID order.
 * A published map receives its first entries in traversal order, which is ascending while all blocks are
 * direct, and later appends always carry the next larger ID, so both representations agree.
 */
export class ElementDomain {
    // The packed set starts with 101 buckets and stores 32 element IDs per block.
    // Every block has its own bucket in this range. Beyond it, preserve the complete rehash history.
    static #FIRST_BUCKET_COUNT = 101

    // Live bit per element ID, 32 IDs per entry; grows past the first buckets as IDs are appended.
    #masks = new Int32Array(ElementDomain.#FIRST_BUCKET_COUNT)
    // Bucket history once a block reaches the first bucket count; null while every block is direct.
    /** @type {PackedKeys|null} */
    #order = null
    /** @type {Int32Array[]} */
    #pages = []
    // Elements handed out through `get`, which are authoritative over their zeroed page triplet.
    /** @type {Map<number, ReplayTriangle>} */
    #records = new Map()
    #last = 0
    #size = 0
    /** @type {PackedMap|null} */
    #general = null

    /**
     * Reports the number of live elements, including materialized records.
     * @returns {number} Size of active triangle set.
     */
    get size() {
        return this.#general?.size ?? this.#size
    }

    /**
     * Reports whether the domain has been materialized as its general `PackedMap`.
     * @returns {boolean} `true` once `publish()` has run.
     */
    get published() {
        return this.#general !== null
    }

    /**
     * Reports whether traversal order can differ from a packed map freshly built over the same IDs.
     * Only blocks beyond the first buckets carry rehash history; a published map keeps its own.
     * @returns {boolean} Whether `forEachId` and `forEachRebuiltId` may visit IDs in different orders.
     */
    get hasRehashHistory() {
        return this.#general !== null || this.#order !== null
    }

    /**
     * Checks membership independently of whether the element's link arrays have been requested.
     * @param {number} id One-based element slot.
     * @returns {boolean} Whether the slot belongs to active triangle set.
     */
    has(id) {
        if (this.#general) {
            return this.#general.has(id)
        }
        return Number.isInteger(id) && id > 0 && id <= this.#last && (this.#masks[id >>> 5] & (1 << (id & 31))) !== 0
    }

    /**
     * Stores an element using its three signed link indices, in mesh triangle order.
     *
     * Out-of-sequence IDs and links that are zero or outside int32 publish the general map first.
     * @param {number} id New element ID.
     * @param {number} first Signed first link.
     * @param {number} second Signed second link.
     * @param {number} third Signed third link.
     * @returns {void}
     */
    append(id, first, second, third) {
        if (
            this.#general ||
            id !== this.#last + 1 ||
            first !== (first | 0) ||
            second !== (second | 0) ||
            third !== (third | 0) ||
            !first ||
            !second ||
            !third
        ) {
            this.publish().set(id, ElementDomain.#record(id, first, second, third))
            return
        }
        const block = id >>> 5
        if (block >= ElementDomain.#FIRST_BUCKET_COUNT) {
            // A published map would hold the direct masks with ElementDomain's 101 buckets here and then
            // materialize them for this block, as PackedMap.set does.
            this.#order ??= PackedKeys.fromDirectMasks(
                this.#masks,
                ElementDomain.#FIRST_BUCKET_COUNT,
                ElementDomain.#FIRST_BUCKET_COUNT
            )
            if (block >= this.#masks.length) {
                const masks = new Int32Array(this.#masks.length * 2)
                masks.set(this.#masks)
                this.#masks = masks
            }
            this.#order.add(id)
        }
        const pageIndex = id >>> 6
        const page = this.#pages[pageIndex] ?? (this.#pages[pageIndex] = new Int32Array(64 * 3))
        const offset = (id & 63) * 3
        page[offset] = first
        page[offset + 1] = second
        page[offset + 2] = third
        this.#masks[block] |= 1 << (id & 31)
        this.#last = id
        this.#size++
    }

    /**
     * Reads signed links from an ordinary unexposed element. A published record is authoritative once read.
     * @param {number} id One-based element slot.
     * @returns {Int32Array|null} Private page with the triplet at (id % 64) * 3, or null when array-backed, missing or deleted.
     */
    page(id) {
        if (this.#general || !this.has(id)) {
            return null
        }
        const page = this.#pages[id >>> 6]
        return page[(id & 63) * 3] !== 0 ? page : null
    }

    /**
     * Returns the mutable element used by constraint processing and diagnostics.
     * @param {number} id One-based element slot.
     * @returns {ReplayTriangle|undefined} Stable triangle record if live.
     */
    get(id) {
        if (this.#general) {
            return this.#general.get(id)
        }
        if (!this.has(id)) {
            return undefined
        }
        const page = this.#pages[id >>> 6]
        const offset = (id & 63) * 3
        if (page[offset] !== 0) {
            this.#records.set(id, ElementDomain.#record(id, page[offset], page[offset + 1], page[offset + 2]))
            page[offset] = 0
        }
        return this.#records.get(id)
    }

    /**
     * Removes the element's membership bit while preserving its allocated ID.
     * @param {number} id One-based element slot.
     * @returns {boolean} Whether the element was live.
     */
    delete(id) {
        if (this.#general) {
            return this.#general.delete(id)
        }
        if (!this.has(id)) {
            return false
        }
        this.#masks[id >>> 5] &= ~(1 << (id & 31))
        this.#order?.delete(id)
        this.#size--
        this.#records.delete(id)
        return true
    }

    /**
     * Visits live elements in packed-map iteration order.
     * @param {function(ReplayTriangle,number): void} visit Synchronous observer of a materialized element and its ID.
     * @returns {void}
     */
    forEachInBucketOrder(visit) {
        if (this.#general) {
            this.#general.forEachInBucketOrder(visit)
            return
        }
        if (this.#order) {
            this.#order.forEach((id) => visit(this.get(id), id))
            return
        }
        for (let block = 0; block <= this.#last >>> 5; block++) {
            let bits = this.#masks[block]
            while (bits !== 0) {
                const id = block * 32 + 31 - Math.clz32(bits & -bits)
                visit(this.get(id), id)
                bits &= bits - 1
            }
        }
    }

    /**
     * Visits live element IDs in packed-map order without materializing their records.
     * A published domain reports every element through its record (page `null`).
     * @param {function(number, Int32Array|null, number): void} visit Synchronous observer of the ID, its signed-link page
     * (or `null` when only a record exists) and the triplet offset in that page. It must not mutate the domain.
     * @returns {void}
     */
    forEachId(visit) {
        if (this.#general) {
            this.#general.forEachInBucketOrder((unusedTriangle, id) => visit(id, null, 0))
            return
        }
        if (this.#order) {
            this.#order.forEach((id) => this.#visitId(id, visit))
            return
        }
        for (let block = 0; block <= this.#last >>> 5; block++) {
            let bits = this.#masks[block]
            while (bits !== 0) {
                this.#visitId(block * 32 + 31 - Math.clz32(bits & -bits), visit)
                bits &= bits - 1
            }
        }
    }

    /**
     * Visits live element IDs in the order of a packed map freshly built from this domain's Map order.
     *
     * `new PackedMap(domain)` applies the entries into empty buckets. Without rehash history that is
     * the order itself; otherwise a fresh key set applies the ascending Map order.
     * @param {function(number, Int32Array|null, number): void} visit Synchronous observer as in `forEachId`. It must not mutate the domain.
     * @returns {void}
     */
    forEachRebuiltId(visit) {
        if (this.#general) {
            new PackedMap(this.#general).forEachInBucketOrder((unusedTriangle, id) => visit(id, null, 0))
            return
        }
        if (!this.#order) {
            this.forEachId(visit)
            return
        }
        const rebuilt = new PackedKeys()
        for (let block = 0; block <= this.#last >>> 5; block++) {
            for (let bits = this.#masks[block]; bits !== 0; bits &= bits - 1) {
                rebuilt.add(block * 32 + 31 - Math.clz32(bits & -bits))
            }
        }
        rebuilt.forEach((id) => this.#visitId(id, visit))
    }

    /**
     * Materializes the ordinary domain on escape or before an out-of-sequence ID is appended.
     * @returns {PackedMap} Writable map preserving live value identities, JS insertion order and bucket history.
     */
    publish() {
        if (!this.#general) {
            this.#general = this.#toPackedMap(null)
            this.#pages = []
            this.#records = new Map()
            this.#order = null
        }
        return this.#general
    }

    /**
     * Copies the domain into an independent map equal to a clone of the published domain.
     *
     * The domain itself stays private. Elements still in pages become fresh records; handed-out records go through `copyValue`.
     * @param {(triangle: ReplayTriangle) => ReplayTriangle} copyValue Copier for records already handed out by `get`.
     * @returns {PackedMap} Map with the published Map order, bucket history and independent records.
     */
    copyToPackedMap(copyValue) {
        return this.#general ? this.#general.clone(copyValue) : this.#toPackedMap(copyValue)
    }

    /**
     * Iterates live element IDs in JavaScript Map order.
     * @yields {number} Live element ID, in ascending order unless published.
     */
    *keys() {
        if (this.#general) {
            yield* this.#general.keys()
            return
        }
        yield* this.#ascendingIds()
    }

    /**
     * Iterates live elements in JavaScript Map order, handing out their mutable records.
     * @yields {ReplayTriangle} Live triangle record.
     */
    *values() {
        for (const id of this.keys()) {
            yield this.get(id)
        }
    }

    /**
     * Iterates the writable records when a constraint requests the full element domain.
     * @yields {[number,ReplayTriangle]} Live element ID and triangle in JS insertion order.
     */
    *entries() {
        for (const id of this.keys()) {
            yield [id, this.get(id)]
        }
    }

    /**
     * Iterates the element domain in JavaScript Map order for bulk mesh operations.
     * @yields {[number,ReplayTriangle]} Live element ID and triangle.
     */
    *[Symbol.iterator]() {
        yield* this.entries()
    }

    /**
     * Calls a visitor for every live element in JavaScript Map order, as Map.prototype.forEach does.
     * Elements removed before their turn are skipped and appended elements are visited.
     * @param {function(ReplayTriangle, number, ElementDomain): void} visit Observer of each record, its ID and this domain.
     * @param {unknown} [receiver] `this` value for the visitor.
     * @returns {void}
     */
    forEach(visit, receiver) {
        for (const id of this.keys()) {
            visit.call(receiver, this.get(id), id, this)
        }
    }

    /**
     * Yields live IDs in ascending order, reading each block again after every visit like a live Map iterator.
     * @yields {number} Live element ID.
     */
    *#ascendingIds() {
        for (let block = 0; block <= this.#last >>> 5; block++) {
            let bits = this.#masks[block]
            while (bits !== 0) {
                const bit = 31 - Math.clz32(bits & -bits)
                yield block * 32 + bit
                if (this.#general) {
                    // A visitor published the domain. Its Map order starts with the IDs that were live, in
                    // ascending order, so the walk resumes after the first of them above the visited ID.
                    let resumed = false
                    for (const id of this.#general.keys()) {
                        resumed ||= id > block * 32 + bit
                        if (resumed) {
                            yield id
                        }
                    }
                    return
                }
                // `2 << 31` is 0, so the bits above bit 31 are cleared as an empty mask.
                bits = this.#masks[block] & ~((2 << bit) - 1)
            }
        }
    }

    /**
     * Visits one ID with its page triplet, or `null` once its record was handed out.
     * @param {number} id Live element ID.
     * @param {function(number, Int32Array|null, number): void} visit Observer of the ID, page and offset.
     * @returns {void}
     */
    #visitId(id, visit) {
        const page = this.#pages[id >>> 6]
        const offset = (id & 63) * 3
        visit(id, page[offset] !== 0 ? page : null, offset)
    }

    /**
     * Builds the general map that publication creates.
     *
     * Without rehash history the map applies the live IDs in ascending traversal order into buckets
     * allocated as soon as any ID existed. Otherwise it adopts a copy of the current bucket chains.
     * @param {((triangle: ReplayTriangle) => ReplayTriangle)|null} copyValue Copier for handed-out records,
     * or null to transfer them and to materialize the page elements as this domain's own records.
     * @returns {PackedMap} General map in ascending JavaScript Map order.
     */
    #toPackedMap(copyValue) {
        const entries = []
        for (let block = 0; block <= this.#last >>> 5; block++) {
            for (let bits = this.#masks[block]; bits !== 0; bits &= bits - 1) {
                const id = block * 32 + 31 - Math.clz32(bits & -bits)
                entries.push([id, copyValue ? this.#copyRecord(id, copyValue) : this.get(id)])
            }
        }
        if (this.#order) {
            const { bucketCount, chains } = this.#order.chains()
            return PackedMap.fromChains(bucketCount, chains, entries)
        }
        const domain = new PackedMap()
        if (this.#last > 0) {
            domain.resize(0)
        }
        for (const [id, triangle] of entries) {
            domain.set(id, triangle)
        }
        return domain
    }

    /**
     * Returns an independent record for one live element without handing out this domain's record.
     * @param {number} id Live element ID.
     * @param {(triangle: ReplayTriangle) => ReplayTriangle} copyValue Copier for a record already handed out.
     * @returns {ReplayTriangle} Fresh triangle record.
     */
    #copyRecord(id, copyValue) {
        const page = this.#pages[id >>> 6]
        const offset = (id & 63) * 3
        return page[offset] !== 0
            ? ElementDomain.#record(id, page[offset], page[offset + 1], page[offset + 2])
            : copyValue(this.#records.get(id))
    }

    /**
     * Reconstructs the regular mutable triangle representation from signed links.
     * @param {number} id Element ID.
     * @param {number} first Signed first link.
     * @param {number} second Signed second link.
     * @param {number} third Signed third link.
     * @returns {ReplayTriangle} Independent mutable triangle data.
     */
    static #record(id, first, second, third) {
        return { id, edgeIds: [Math.abs(first), Math.abs(second), Math.abs(third)], edgeOrientations: [first > 0, second > 0, third > 0] }
    }
}

/** Tracks live replay link allocations and maintains consistent cleanup state. */
export class LiveReplayCleanup {
    /** @type {WeakMap<object, ReplayCleanupTracker>} */
    static #trackers = new WeakMap()

    /**
     * Tracks incidence changes during an exclusively owned registered-node batch.
     * Triangle insertion and removal maintain the incident triangle lists,
     * and mesh link removal refuses links with live elements. Validate that invariant once;
     * those same mutation paths then identify every possible empty free link.
     * Link allocation order is retained separately because the deleted-ID queue must
     * match the former insertion-ordered Map sweep, even when IDs are reused.
     * @param {object} state Exclusively owned replay graph.
     * @returns {boolean} Whether incidence supports incremental cleanup.
     */
    static beginCleanup(state) {
        LiveReplayCleanup.#trackers.delete(state)
        if (!LiveReplayCleanup.#hasConsistentIncidence(state)) {
            return false
        }
        // Indexed storage numbers its registrations itself; other link maps need their own record of it.
        const indexed = state.links instanceof IndexedLinkMap
        const tracker = {
            links: state.links,
            triangles: state.triangles,
            orders: indexed ? null : new Map(),
            nextOrder: 0,
            pending: new Set()
        }
        for (const link of state.links.values()) {
            tracker.orders?.set(link.id, tracker.nextOrder++)
            if (!link.frontier && link.triangleIds.length === 0) {
                tracker.pending.add(link.id)
            }
        }
        LiveReplayCleanup.#trackers.set(state, tracker)
        return true
    }

    /**
     * Reports whether the graph's empty free links are being collected for an incremental cleanup.
     * @param {object} state Replay graph.
     * @returns {boolean} Whether links left without elements must be reported through `recordReplayEmptyLink`.
     */
    static isTracking(state) {
        return LiveReplayCleanup.#trackers.has(state)
    }

    /**
     * Checks that every live element is listed by each of its three links.
     *
     * The check is a pure predicate, so its traversal order is free. Element domain pages are read in
     * place, which keeps a private domain from handing out a record per element.
     * @param {object} state Replay graph with links and elements.
     * @returns {boolean} Whether all element-to-link incidences are mirrored on the links.
     */
    static #hasConsistentIncidence(state) {
        /**
         * Tests whether one link lists an element.
         * @param {number} edgeId Link ID.
         * @param {number} id Element ID.
         * @returns {boolean} Whether the link exists and lists the element.
         */
        const lists = (edgeId, id) => state.links.get(edgeId)?.triangleIds.includes(id) === true
        const domain = state.triangles
        if (domain instanceof ElementDomain) {
            let consistent = true
            domain.forEachId((id, page, offset) => {
                if (!consistent) {
                    return
                }
                if (page) {
                    consistent =
                        lists(Math.abs(page[offset]), id) && lists(Math.abs(page[offset + 1]), id) && lists(Math.abs(page[offset + 2]), id)
                } else {
                    consistent = domain.get(id).edgeIds.every((edgeId) => lists(edgeId, id))
                }
            })
            return consistent
        }
        for (const [id, triangle] of domain) {
            if (!triangle.edgeIds.every((edgeId) => lists(edgeId, id))) {
                return false
            }
        }
        return true
    }

    /**
     * Registers a new link's actual allocation position, including reused IDs.
     *
     * A worklist entry left from the former life of a recycled ID then refers to the new link and its
     * position. It is dropped when that link is not a free candidate.
     * @param {object} state Working state shared by this operation.
     * @param {ReplayLink} link Newly registered live link.
     * @returns {void} Updates the supplied state.
     */
    static recordReplayLinkAllocation(state, link) {
        const tracker = LiveReplayCleanup.#trackers.get(state)
        if (!tracker) {
            return
        }
        tracker.orders?.set(link.id, tracker.nextOrder++)
        if (!link.frontier && link.triangleIds.length === 0) {
            tracker.pending.add(link.id)
        } else {
            tracker.pending.delete(link.id)
        }
    }

    /**
     * Marks the last element's detachment without scanning unrelated links.
     * @param {object} state Working state shared by this operation.
     * @param {ReplayLink} link Live link whose element list or frontier state changed.
     * @returns {void} Updates the supplied state.
     */
    static recordReplayEmptyLink(state, link) {
        const tracker = LiveReplayCleanup.#trackers.get(state)
        if (!tracker || link.frontier || link.triangleIds.length !== 0) {
            return
        }
        if (tracker.orders?.has(link.id) === false) {
            LiveReplayCleanup.#trackers.delete(state)
        } else {
            tracker.pending.add(link.id)
        }
    }

    /**
     * Falls back to complete validation if a caller constructs an incomplete element.
     * @param {object} state Working state shared by this operation.
     * @returns {void} Updates the supplied state.
     */
    static invalidateCleanup(state) {
        LiveReplayCleanup.#trackers.delete(state)
    }

    /**
     * Cleans changed free links in the same allocation order as the complete sweep.
     * A whole-map replacement falls back to ordinary synchronization. Only the
     * incidence-maintaining mutation functions run inside this owned session.
     * @param {object} state Owned replay graph.
     * @param {function(object,number):void} removeLink Ordinary guarded mesh link removal operation.
     * @returns {boolean} Whether incremental synchronization handled this graph.
     */
    static synchronizeTrackedReplay(state, removeLink) {
        const tracker = LiveReplayCleanup.#trackers.get(state)
        if (!tracker) {
            return false
        }
        if (tracker.links !== state.links || tracker.triangles !== state.triangles) {
            LiveReplayCleanup.#trackers.delete(state)
            return false
        }
        if (tracker.pending.size === 0) {
            return true
        }
        const { links, orders } = tracker
        const pending = []
        for (const id of tracker.pending) {
            const link = links.get(id)
            if (links.has(id) && !link.frontier && link.triangleIds.length === 0) {
                pending.push({ id, order: orders ? orders.get(id) : links.allocationOrder(id) })
            }
        }
        tracker.pending.clear()
        // Removing a link changes no other link's elements or frontier state.
        pending.sort((first, second) => first.order - second.order)
        for (const { id } of pending) {
            removeLink(state, id)
        }
        return true
    }

    /**
     * Releases the batch's worklist when its graph is exported or ordinary insertion resumes.
     * @param {object} state Working state shared by this operation.
     * @returns {void} Updates the supplied state.
     */
    static endCleanup(state) {
        LiveReplayCleanup.#trackers.delete(state)
    }
}

/**
 * Lists the link slots that are available for reuse, in the order of their removal.
 * The removal of the auxiliary elements frees the links of a whole mesh at once. Taking the first entry of such a long array would
 * move all others.
 */
export class LinkReuseQueue {
    static #MIN_FREE_SLOTS = 4096

    // The waiting IDs occupy the slots from the next one up to the end.
    /** @type {number[]} */
    #slots
    #next = 0
    #end

    /**
     * Starts with waiting IDs.
     * @param {Iterable<number>} [ids=[]] IDs in the order of their removal.
     */
    constructor(ids = []) {
        this.#slots = [...ids]
        this.#end = this.#slots.length
    }

    /**
     * Counts the waiting IDs.
     * @returns {number} Number of links that can be reused.
     */
    get length() {
        return this.#end - this.#next
    }

    /**
     * Adds the ID of a removed link.
     * @param {number} id Link ID that is not waiting already.
     * @returns {void}
     */
    push(id) {
        if (this.#next > LinkReuseQueue.#MIN_FREE_SLOTS && this.#next * 2 > this.#end) {
            this.#slots.copyWithin(0, this.#next, this.#end)
            this.#end -= this.#next
            this.#next = 0
        }
        this.#slots[this.#end] = id
        this.#end += 1
    }

    /**
     * Takes the ID that has waited longest.
     * @returns {number|undefined} Link ID, or undefined when none is waiting.
     */
    shift() {
        if (this.#next === this.#end) {
            return undefined
        }
        const id = this.#slots[this.#next]
        this.#next += 1
        if (this.#next === this.#end) {
            this.#next = 0
            this.#end = 0
        }
        return id
    }

    /**
     * Copies the waiting IDs.
     * @returns {number[]} IDs in the order of their removal.
     */
    slice() {
        return this.#slots.slice(this.#next, this.#end)
    }

    /**
     * Visits a copy of the waiting IDs.
     * @returns {Iterator<number>} IDs in the order of their removal.
     */
    [Symbol.iterator]() {
        return this.slice().values()
    }
}
