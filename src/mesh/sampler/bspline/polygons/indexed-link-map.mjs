import { PackedKeys } from './packed-keys.mjs'
import { PackedMap } from './packed-map.mjs'

/** @import { ReplayLink } from './types.mjs' */

/**
 * Keeps indexed link slots independent of membership in the active set.
 * Mesh link removal marks a slot deleted and queues its ID, but indexed link lookup and an already
 * collected polygon still address that slot until a later mesh link insertion substitutes it.
 *
 * Link IDs are the consecutive positive integers of Delaunay mesh topology, and cavity replay removes and
 * reuses them continuously. The inherited Map therefore stays empty; three structures answer its interface:
 * the slots addressed by ID, the packed active link set membership for the order, and an append-only
 * allocation log for the JavaScript Map order. A log entry is live while it still carries the sequence
 * number of its ID's current registration, so removing and reusing an ID costs no hash table update.
 */
export class IndexedLinkMap extends PackedMap {
    // Each block holds 32 IDs. The first allocation has 101 buckets, and each block
    // below that count owns its bucket.
    static #FIRST_BUCKET_COUNT = 101
    // A shorter log is never compacted.
    static #MIN_COMPACTED_LOG = 64

    // Meshing's indexed key-value map addresses retained links by integer slot.
    // Domain membership is tracked separately; direct slot reads avoid
    // a second hash lookup during every triangle/cavity traversal.
    /** @type {ReplayLink[]} */
    #slots = []
    // Membership bits by block while every block is direct, then the complete bucket history.
    #masks = new Int32Array(16)
    /** @type {PackedKeys|null} */
    #order = null
    #bucketCount = 1
    // Registration log: IDs with their ascending sequence numbers, and each live ID's current number (-1 once removed).
    /** @type {number[]} */
    #logIds = []
    /** @type {number[]} */
    #logSequences = []
    /** @type {number[]} */
    #sequences = [-1]
    #nextSequence = 0
    #compactions = 0
    #size = 0

    /**
     * Creates empty indexed storage, then registers any initial live links.
     * @param {Iterable<[number, ReplayLink]>} [entries=[]] Positive link IDs with their records, in registration order.
     */
    constructor(entries = []) {
        super()
        for (const [id, link] of entries) {
            this.set(id, link)
        }
    }

    /**
     * Returns the number of live links.
     * @returns {number} Size of active link set.
     */
    get size() {
        return this.#size
    }

    /**
     * Returns the current bucket count for diagnostics.
     * @returns {number} Allocated bucket count.
     */
    get bucketCount() {
        return this.#order ? this.#order.bucketCount : this.#bucketCount
    }

    /**
     * Returns an indexed slot even after its live-domain membership was removed.
     * @param {number} id Link ID.
     * @returns {ReplayLink|undefined} Live or retained deleted link, or undefined for a slot that was never used.
     */
    get(id) {
        return this.#slots[id]
    }

    /**
     * Tests membership in the live link domain.
     * @param {number} id Link ID.
     * @returns {boolean} Whether the link is live.
     */
    has(id) {
        return this.#sequences[id] >= 0
    }

    /**
     * Returns the position of a live link in registration order, which is the order of `values()`.
     * @param {number} id Link ID.
     * @returns {number} Number that is larger for every later registration, or -1 when the link is not live.
     */
    allocationOrder(id) {
        return this.#sequences[id] ?? -1
    }

    /**
     * Adds or substitutes an indexed slot and registers it in the live domain.
     * @param {number} id Positive link ID.
     * @param {ReplayLink} link Link record owned by this storage; its `deleted` flag is cleared.
     * @returns {IndexedLinkMap} This storage.
     */
    set(id, link) {
        link.deleted = false
        this.#slots[id] = link
        const block = id >>> 5
        if (this.#order === null && block < IndexedLinkMap.#FIRST_BUCKET_COUNT) {
            if (block >= this.#masks.length) {
                const masks = new Int32Array(IndexedLinkMap.#FIRST_BUCKET_COUNT)
                masks.set(this.#masks)
                this.#masks = masks
            }
            this.#masks[block] |= 1 << (id & 31)
            this.#bucketCount = Math.max(this.#bucketCount, IndexedLinkMap.#FIRST_BUCKET_COUNT)
        } else {
            this.#order ??= PackedKeys.fromDirectMasks(this.#masks, this.#masks.length, this.#bucketCount)
            this.#order.add(id)
        }
        if (this.#sequences[id] >= 0) {
            return this
        }
        if (this.#logIds.length >= IndexedLinkMap.#MIN_COMPACTED_LOG && this.#logIds.length > 2 * this.#size) {
            this.#compactLog()
        }
        const sequence = this.#nextSequence++
        this.#sequences[id] = sequence
        this.#logIds.push(id)
        this.#logSequences.push(sequence)
        this.#size++
        return this
    }

    /**
     * Replaces a live slot after position compaction without reallocating its domain bit.
     * Indexed link lookup and live-domain iteration must observe the same remapped endpoints.
     * @param {number} id Existing live slot.
     * @param {ReplayLink} link Remapped link.
     * @returns {IndexedLinkMap} This storage.
     */
    substitute(id, link) {
        if (!this.has(id)) {
            throw new Error('Cannot substitute an inactive indexed link')
        }
        this.#slots[id] = link
        return this
    }

    /**
     * Removes domain membership while retaining the deleted indexed slot.
     * @param {number} id Link ID.
     * @returns {boolean} Whether the link was live.
     */
    delete(id) {
        if (!(this.#sequences[id] >= 0)) {
            return false
        }
        this.#sequences[id] = -1
        this.#size--
        if (this.#order === null) {
            this.#masks[id >>> 5] &= ~(1 << (id & 31))
        } else {
            this.#order.delete(id)
        }
        const link = this.#slots[id]
        link.deleted = true
        link.frontier = false
        return true
    }

    /**
     * Visits live links in packed integer set<int> traversal order.
     * @param {function(ReplayLink, number): void} visit Link/ID visitor; it must not add or remove links.
     * @returns {void}
     */
    forEachInBucketOrder(visit) {
        if (this.#order) {
            this.#order.forEach((id) => visit(this.#slots[id], id))
            return
        }
        for (let block = 0; block < this.#masks.length; block++) {
            let bits = this.#masks[block]
            while (bits !== 0) {
                const id = block * 32 + 31 - Math.clz32(bits & -bits)
                visit(this.#slots[id], id)
                bits &= bits - 1
            }
        }
    }

    /**
     * Iterates live links in registration order with ordinary Map semantics under concurrent changes:
     * a link removed before its turn is skipped, and a link registered during the walk is visited at the end.
     * @returns {IterableIterator<[number, ReplayLink]>} Iterator over link IDs and their current records.
     */
    entries() {
        return this.#walk((id) => [id, this.#slots[id]])
    }

    /**
     * Iterates live link IDs like `entries`.
     * @returns {IterableIterator<number>} Iterator over link IDs.
     */
    keys() {
        return this.#walk((id) => id)
    }

    /**
     * Iterates live link records like `entries`.
     * @returns {IterableIterator<ReplayLink>} Iterator over current records.
     */
    values() {
        return this.#walk((id) => this.#slots[id])
    }

    /**
     * Iterates live entries in registration order.
     * @returns {IterableIterator<[number, ReplayLink]>} Live link entries.
     */
    [Symbol.iterator]() {
        return this.entries()
    }

    /**
     * Visits live links in registration order, as Map.prototype.forEach does.
     * @param {function(ReplayLink, number, IndexedLinkMap): void} visit Callback receiving the record, its ID and this storage.
     * @param {unknown} [receiver] Optional callback receiver.
     * @returns {void}
     */
    forEach(visit, receiver) {
        for (let position = 0; position < this.#logIds.length;) {
            const id = this.#logIds[position]
            const sequence = this.#logSequences[position]
            position++
            if (this.#sequences[id] === sequence) {
                const compactions = this.#compactions
                visit.call(receiver, this.#slots[id], id, this)
                if (compactions !== this.#compactions) {
                    position = this.#positionAfter(sequence)
                }
            }
        }
    }

    /**
     * Clones both the active link history and the indexed slots, including deleted entries.
     * A plain packed-map clone loses deleted slots and also loses indexed reads
     * for links deleted during the next polygon cleanup.
     * @param {(link: ReplayLink) => ReplayLink} [copyValue] Independent link-value copier. Without it both storages share the records.
     * @returns {IndexedLinkMap} Branch with independent storage and bucket history.
     */
    clone(copyValue) {
        const result = new IndexedLinkMap()
        result.#slots = copyValue ? this.#slots.map((link) => copyValue(link)) : this.#slots.slice()
        result.#masks = this.#masks.slice()
        result.#order = this.#order?.clone() ?? null
        result.#bucketCount = this.#bucketCount
        result.#logIds = this.#logIds.slice()
        result.#logSequences = this.#logSequences.slice()
        result.#sequences = this.#sequences.slice()
        result.#nextSequence = this.#nextSequence
        result.#size = this.#size
        return result
    }

    /**
     * Clears both the domain and its indexed slots while retaining the allocated bucket count.
     * @returns {void}
     */
    clear() {
        this.#bucketCount = this.bucketCount
        this.#order = null
        this.#masks.fill(0)
        this.#slots = []
        this.#sequences = [-1]
        this.#logIds = []
        this.#logSequences = []
        this.#compactions++
        this.#size = 0
    }

    /**
     * Applies hash table resizing to the domain membership.
     * @param {number} requestedCount Requested packed-node capacity.
     * @returns {void}
     */
    resize(requestedCount) {
        this.#order ??= PackedKeys.fromDirectMasks(this.#masks, this.#masks.length, this.bucketCount)
        this.#order.resize(requestedCount)
    }

    /**
     * Walks the registration log for the public iterators.
     * @template T
     * @param {function(number): T} select Value to produce for a live link ID, read when its turn comes.
     * @yields {T} Selected value of each live link.
     */
    *#walk(select) {
        for (let position = 0; position < this.#logIds.length;) {
            const id = this.#logIds[position]
            const sequence = this.#logSequences[position]
            position++
            if (this.#sequences[id] === sequence) {
                const compactions = this.#compactions
                yield select(id)
                if (compactions !== this.#compactions) {
                    position = this.#positionAfter(sequence)
                }
            }
        }
    }

    /**
     * Drops log entries of removed registrations, keeping the sequence numbers of the live ones.
     * @returns {void}
     */
    #compactLog() {
        let kept = 0
        for (let position = 0; position < this.#logIds.length; position++) {
            const id = this.#logIds[position]
            const sequence = this.#logSequences[position]
            if (this.#sequences[id] === sequence) {
                this.#logIds[kept] = id
                this.#logSequences[kept] = sequence
                kept++
            }
        }
        this.#logIds.length = kept
        this.#logSequences.length = kept
        this.#compactions++
    }

    /**
     * Finds where a walk continues after the log was compacted or cleared.
     * @param {number} sequence Sequence number of the last visited registration.
     * @returns {number} Position of the first registration with a larger number.
     */
    #positionAfter(sequence) {
        let low = 0
        let high = this.#logSequences.length
        while (low < high) {
            const middle = (low + high) >>> 1
            if (this.#logSequences[middle] <= sequence) {
                low = middle + 1
            } else {
                high = middle
            }
        }
        return low
    }
}
