/** @import { ReplayLink } from './types.mjs' */

/**
 * Integer-key membership with packed integer set iteration order and no per-key values.
 *
 * The bucket logic is a copy of PackedMap's general mode: 32 keys per packed node, one bit per
 * key, nodes hashed by `block % bucketCount`, buckets walked in ascending order and each bucket chain
 * newest node first. Before adding a key, allocate the next bucket count when the map is empty
 * or when nodes outnumber buckets. Rebuild the chains by prepending the nodes in their
 * previous iteration order. Element domains retain this complete
 * rehash history while their element links stay in typed pages.
 */
export class PackedKeys {
    // Next prime bucket count, identical to PackedMap's table.
    static #MAP_PRIMES = [
        101, 1009, 2003, 5003, 10007, 20011, 37003, 57037, 65003, 100019, 209953, 472393, 995329, 2359297, 4478977, 9437185, 17915905,
        35831809, 71663617, 150994945, 301989889, 573308929, 1019215873, 2038431745
    ]

    #bucketCount
    #size = 0
    #nodeCount = 0
    // Packed nodes by block: a block has a node exactly while its mask is nonzero. Blocks are addressed
    // directly because owners allocate IDs consecutively.
    #masks = new Int32Array(0)
    // Bucket chains as linked lists of `block + 1`, newest node first; 0 ends a chain.
    #heads
    #following = new Int32Array(0)

    /**
     * Creates an empty key set.
     * @param {number} [bucketCount=1] Bucket count already allocated by the map being continued.
     */
    constructor(bucketCount = 1) {
        this.#bucketCount = bucketCount
        this.#heads = new Int32Array(bucketCount)
    }

    /**
     * Continues a packed map whose keys all lie in distinct first-prime buckets.
     *
     * This is PackedMap's materialization of its direct masks: every nonzero block becomes the
     * only node of bucket `block + 1`, because the block index is below the bucket count.
     * @param {Int32Array|number[]} masks Bit mask per 32-key block, indexed by block.
     * @param {number} blockCount Number of leading mask entries to read; missing entries count as empty.
     * @param {number} bucketCount Bucket count of the continued map, at least `blockCount`.
     * @returns {PackedKeys} Key set with the same membership and bucket chains.
     */
    static fromDirectMasks(masks, blockCount, bucketCount) {
        const keys = new PackedKeys(bucketCount)
        keys.#reserve(blockCount)
        for (let block = 0; block < blockCount; block++) {
            const mask = masks[block] | 0
            if (mask !== 0) {
                keys.#masks[block] = mask
                keys.#heads[block] = block + 1
                keys.#nodeCount++
                // Each set bit is one member key.
                for (let bits = mask; bits !== 0; bits &= bits - 1) {
                    keys.#size++
                }
            }
        }
        return keys
    }

    /**
     * Returns the number of member keys.
     * @returns {number} Member count.
     */
    get size() {
        return this.#size
    }

    /**
     * Returns the current bucket count.
     * @returns {number} Bucket count.
     */
    get bucketCount() {
        return this.#bucketCount
    }

    /**
     * Tests membership of one nonnegative integer key.
     * @param {number} key Candidate key; non-integers and negative values are never members.
     * @returns {boolean} Whether the key is a member.
     */
    has(key) {
        return key === key >>> 0 && (this.#masks[key >>> 5] & (1 << (key & 31))) !== 0
    }

    /**
     * Adds one nonnegative integer key, mirroring PackedMap's general-mode `set`.
     * @param {number} key Key to add; callers pass nonnegative integers below 2^31.
     * @returns {void}
     */
    add(key) {
        const block = key >>> 5
        // Check the load factor before looking up the key, so even an
        // existing key can trigger hash table resizing, exactly like PackedMap.set.
        if (this.#size === 0 || this.#nodeCount > this.#bucketCount) {
            this.resize(this.#nodeCount)
        }
        if (block >= this.#masks.length) {
            this.#reserve(block + 1)
        }
        const mask = this.#masks[block]
        if (mask === 0) {
            // A new packed node becomes the head of its bucket chain.
            const bucket = block % this.#bucketCount
            this.#following[block] = this.#heads[bucket]
            this.#heads[bucket] = block + 1
            this.#nodeCount++
        }
        const bit = 1 << (key & 31)
        if ((mask & bit) === 0) {
            this.#masks[block] = mask | bit
            this.#size++
        }
    }

    /**
     * Removes one key and drops its packed node once the node has no member left.
     * @param {number} key Key to remove.
     * @returns {boolean} Whether the key was a member.
     */
    delete(key) {
        if (!this.has(key)) {
            return false
        }
        const block = key >>> 5
        const mask = this.#masks[block] & ~(1 << (key & 31))
        this.#masks[block] = mask
        this.#size--
        if (mask === 0) {
            this.#nodeCount--
            this.#unlinkNode(block)
        }
        return true
    }

    /**
     * Visits every member key in packed integer set iterator order.
     *
     * The walk reads the bucket list and each node mask once, exactly like PackedMap.forEachInBucketOrder.
     * @param {(key: number) => void} visit Called once per member key; it must not change this set.
     * @returns {void}
     */
    forEach(visit) {
        const masks = this.#masks
        const following = this.#following
        for (const head of this.#heads) {
            for (let node = head; node !== 0; node = following[node - 1]) {
                let bits = masks[node - 1]
                while (bits !== 0) {
                    visit((node - 1) * 32 + 31 - Math.clz32(bits & -bits))
                    bits &= bits - 1
                }
            }
        }
    }

    /**
     * Copies this set with its bucket history.
     * @returns {PackedKeys} Independent set that continues the same rehash history.
     */
    clone() {
        const copy = new PackedKeys(0)
        copy.#bucketCount = this.#bucketCount
        copy.#size = this.#size
        copy.#nodeCount = this.#nodeCount
        copy.#masks = this.#masks.slice()
        copy.#heads = this.#heads.slice()
        copy.#following = this.#following.slice()
        return copy
    }

    /**
     * Copies the bucket chains for a PackedMap that continues this exact rehash history.
     * @returns {{bucketCount: number, chains: Array<[number, import('./types.mjs').PackedNode[]]>}} Bucket count and independent chain copies, newest node first.
     */
    chains() {
        const chains = []
        for (let bucket = 0; bucket < this.#heads.length; bucket++) {
            const chain = []
            for (let node = this.#heads[bucket]; node !== 0; node = this.#following[node - 1]) {
                chain.push({ block: node - 1, mask: this.#masks[node - 1] })
            }
            if (chain.length > 0) {
                chains.push([bucket + 1, chain])
            }
        }
        return { bucketCount: this.#bucketCount, chains }
    }

    /**
     * Rebuilds the bucket chains for the next prime, as PackedMap.resize does.
     * @param {number} requestedCount Requested packed-node capacity, normally the current packed node count.
     * @returns {void}
     */
    resize(requestedCount) {
        let nextCount = PackedKeys.#MAP_PRIMES.find((prime) => prime > requestedCount) ?? requestedCount + 1
        if (nextCount <= this.#bucketCount) {
            if (this.#size !== 0) {
                return
            }
            nextCount = this.#bucketCount
        }
        const heads = new Int32Array(nextCount)
        const following = new Int32Array(this.#following.length)
        for (const head of this.#heads) {
            for (let node = head; node !== 0; node = this.#following[node - 1]) {
                const bucket = (node - 1) % nextCount
                following[node - 1] = heads[bucket]
                heads[bucket] = node
            }
        }
        this.#heads = heads
        this.#following = following
        this.#bucketCount = nextCount
    }

    /**
     * Removes an emptied packed node from its bucket chain.
     * @param {number} block Block whose mask has just become zero.
     * @returns {void}
     */
    #unlinkNode(block) {
        const bucket = block % this.#bucketCount
        let previous = 0
        let node = this.#heads[bucket]
        while (node !== block + 1) {
            previous = node
            node = this.#following[node - 1]
        }
        if (previous === 0) {
            this.#heads[bucket] = this.#following[block]
        } else {
            this.#following[previous - 1] = this.#following[block]
        }
    }

    /**
     * Grows the block storage to at least the requested number of blocks.
     * @param {number} blockCount Number of addressable blocks needed.
     * @returns {void}
     */
    #reserve(blockCount) {
        if (blockCount <= this.#masks.length) {
            return
        }
        const capacity = Math.max(blockCount, this.#masks.length * 2, 16)
        const masks = new Int32Array(capacity)
        masks.set(this.#masks)
        const following = new Int32Array(capacity)
        following.set(this.#following)
        this.#masks = masks
        this.#following = following
    }
}

// Next prime bucket count table; these sizes govern hash iteration.
/**
 * Stores positive mesh element IDs and preserves packed-set iteration order.
 *
 * A JavaScript Map stores the associated values. Each bucket chains the same mutable packed nodes
 * indexed by block, as in packed integer insertion, Remove, and hash table resizing.
 */
export class PackedMap extends Map {
    static #MAP_PRIMES = [
        101, 1009, 2003, 5003, 10007, 20011, 37003, 57037, 65003, 100019, 209953, 472393, 995329, 2359297, 4478977, 9437185, 17915905,
        35831809, 71663617, 150994945, 301989889, 573308929, 1019215873, 2038431745
    ]

    #bucketCount = 1
    // Blocks below the first prime always occupy distinct buckets, even after an explicit resize.
    // Their masks alone encode all of packed integer set's mutable traversal history.
    /** @type {number[]|null} */
    #directMasks = []
    /** @type {Map<number, import('./types.mjs').PackedNode>|null} */
    #blocks = null
    /** @type {Map<number, import('./types.mjs').PackedNode[]>|null} */
    #buckets = null
    #orderedBuckets = null

    /**
     * Builds a map by replaying entry insertion in source order.
     * @param {Iterable<[number, unknown]>} [entries=[]] Positive integer entries.
     */
    constructor(entries = []) {
        super()
        for (const [key, value] of entries) {
            this.set(key, value)
        }
    }

    /**
     * Snapshots the IDs obtained by inserting matching domain members into a new packed map.
     * Traverse the active links before inserting the selected keys.
     * @template T
     * @param {Map<number, T>} domain Domain or entries in their original insertion order.
     * @param {function(T): boolean} accepts Whether to include the live value at this ID.
     * @returns {number[]} Selected IDs in the new map's traversal order.
     */
    static selectKeys(domain, accepts) {
        const source = domain instanceof PackedMap ? domain : new PackedMap(domain)
        const keys = []
        let ordered = true
        let previous = -1
        // Each node packs 32 IDs. Below the initial
        // bucket count, adjacent blocks cannot collide or trigger a rehash.
        const firstBlockLimit = PackedMap.#MAP_PRIMES[0] * 32
        source.forEachInBucketOrder((value, key) => {
            if (accepts(value)) {
                keys.push(key)
                ordered &&= key > previous && key < firstBlockLimit
                previous = key
            }
        })
        if (ordered) {
            return keys
        }
        const selected = new PackedMap()
        for (const key of keys) {
            selected.set(key, true)
        }
        keys.length = 0
        selected.forEachInBucketOrder((unusedValue, key) => keys.push(key))
        return keys
    }

    /**
     * Returns the current bucket count for diagnostics.
     * @returns {number} Allocated bucket count.
     */
    get bucketCount() {
        return this.#bucketCount
    }

    /**
     * Adds one integer key using packed-block allocation and growth.
     * @param {number} key Mesh element ID.
     * @param {unknown} value Associated mesh object.
     * @returns {PackedMap} This map.
     */
    set(key, value) {
        const block = Math.floor(key / 32)
        if (this.#directMasks) {
            if (Number.isInteger(key) && key >= 0 && block < PackedMap.#MAP_PRIMES[0]) {
                this.#bucketCount = Math.max(this.#bucketCount, PackedMap.#MAP_PRIMES[0])
                this.#directMasks[block] = this.#directMasks[block] | 0 | (1 << (key & 31))
                return super.set(key, value)
            }
            this.#materializeBuckets()
        }
        if (this.size === 0 || this.#blocks.size > this.#bucketCount) {
            this.resize(this.#blocks.size)
        }
        let node = this.#blocks.get(block)
        if (!node) {
            node = { block, mask: 0 }
            this.#blocks.set(block, node)
            const bucket = (block % this.#bucketCount) + 1
            if (!this.#buckets.has(bucket)) {
                this.#orderedBuckets = null
            }
            const chain = this.#buckets.get(bucket) ?? []
            chain.unshift(node)
            this.#buckets.set(bucket, chain)
        }
        // Bit insertion into a packed set uses one bit per integer in its 32-value block.
        node.mask |= 1 << (key % 32)
        return super.set(key, value)
    }

    /**
     * Removes an element and releases its packed node when its last bit is cleared.
     * @param {number} key Mesh element ID.
     * @returns {boolean} Whether the key existed.
     */
    delete(key) {
        if (!super.delete(key)) {
            return false
        }
        const block = Math.floor(key / 32)
        if (this.#directMasks) {
            this.#directMasks[block] &= ~(1 << (key & 31))
            return true
        }
        const node = this.#blocks.get(block)
        node.mask &= ~(1 << (key % 32))
        if (node.mask === 0) {
            this.#blocks.delete(block)
            const bucket = (block % this.#bucketCount) + 1
            const chain = this.#buckets.get(bucket)
            chain.splice(chain.indexOf(node), 1)
            if (chain.length === 0) {
                this.#buckets.delete(bucket)
                this.#orderedBuckets = null
            }
        }
        return true
    }

    /**
     * Clears keys while retaining the map's allocated bucket-count setting.
     * @returns {void}
     */
    clear() {
        super.clear()
        this.#directMasks = []
        this.#blocks = null
        this.#buckets = null
        this.#orderedBuckets = null
    }

    /**
     * Rehashes occupied blocks in the exact old-bucket traversal order.
     * @param {number} requestedCount Requested packed-node capacity.
     * @returns {void}
     */
    resize(requestedCount) {
        let nextCount = PackedMap.#MAP_PRIMES.find((prime) => prime > requestedCount) ?? requestedCount + 1
        if (nextCount <= this.#bucketCount) {
            if (this.size !== 0) {
                return
            }
            nextCount = this.#bucketCount
        }
        if (this.#directMasks) {
            this.#bucketCount = nextCount
            return
        }
        const buckets = new Map()
        for (const bucket of this.#computedBuckets()) {
            for (const node of this.#buckets.get(bucket)) {
                const nextBucket = (node.block % nextCount) + 1
                const chain = buckets.get(nextBucket) ?? []
                chain.unshift(node)
                buckets.set(nextBucket, chain)
            }
        }
        this.#buckets = buckets
        this.#orderedBuckets = null
        this.#bucketCount = nextCount
    }

    /**
     * Reads bucket chains and ascending set bits within each packed block.
     * @returns {[number, unknown][]} Entries in domain traversal order.
     */
    computedEntries() {
        const result = []
        this.forEachInBucketOrder((value, key) => result.push([key, value]))
        return result
    }

    /**
     * Visits live entries without temporary pairs, in packed-set order.
     * The callback must not mutate the container during this internal traversal.
     * @param {function(unknown, number): void} visit Value/key visitor.
     * @returns {void}
     */
    forEachInBucketOrder(visit) {
        if (this.#directMasks) {
            for (let block = 0; block < this.#directMasks.length; block++) {
                let bits = this.#directMasks[block] | 0
                while (bits !== 0) {
                    const key = block * 32 + 31 - Math.clz32(bits & -bits)
                    visit(this.get(key), key)
                    bits &= bits - 1
                }
            }
            return
        }
        for (const bucket of this.#computedBuckets()) {
            for (const node of this.#buckets.get(bucket)) {
                let bits = node.mask
                while (bits !== 0) {
                    const bit = 31 - Math.clz32(bits & -bits)
                    const key = node.block * 32 + bit
                    visit(this.get(key), key)
                    bits &= bits - 1
                }
            }
        }
    }

    /**
     * Reads occupied buckets in traversal order until bucket membership changes or the map rehashes.
     * @returns {number[]} Occupied bucket numbers in increasing order.
     */
    #computedBuckets() {
        return (this.#orderedBuckets ??= [...this.#buckets.keys()].sort((left, right) => left - right))
    }

    /**
     * Restores the bucket chains before inserting the first potentially colliding block.
     * Each occupied direct block starts a singleton chain in its existing bucket.
     * @returns {void}
     */
    #materializeBuckets() {
        this.#blocks = new Map()
        this.#buckets = new Map()
        for (let block = 0; block < this.#directMasks.length; block++) {
            const mask = this.#directMasks[block] | 0
            if (mask !== 0) {
                const node = { block, mask }
                this.#blocks.set(block, node)
                this.#buckets.set(block + 1, [node])
            }
        }
        this.#directMasks = null
    }

    /**
     * Builds a general-mode map that continues another packed structure's exact rehash history.
     * @param {number} bucketCount Bucket count of the continued structure.
     * @param {Array<[number, import('./types.mjs').PackedNode[]]>} chains Owned chain per one-based bucket, newest node first; the nodes are adopted.
     * @param {Iterable<[number, unknown]>} entries Member keys with their values, in Map insertion order.
     * @returns {PackedMap} Map whose keys and Map order follow `entries` and whose traversal order follows `chains`.
     */
    static fromChains(bucketCount, chains, entries) {
        const result = new PackedMap()
        for (const [key, value] of entries) {
            Map.prototype.set.call(result, key, value)
        }
        result.#bucketCount = bucketCount
        result.#directMasks = null
        result.#blocks = new Map()
        result.#buckets = new Map()
        for (const [bucket, chain] of chains) {
            for (const node of chain) {
                result.#blocks.set(node.block, node)
            }
            result.#buckets.set(bucket, chain)
        }
        return result
    }

    /**
     * Clones a replay branch without replaying allocation or changing its bucket history.
     * @param {((value: unknown) => unknown)} [copyValue] Optional copier for associated values. Without it the two maps share those values.
     * @param {PackedMap} [result=new PackedMap()] Empty domain storage for a specialized indexed map.
     * @returns {PackedMap} Independent state with the same iteration order.
     */
    clone(copyValue, result = new PackedMap()) {
        for (const [key, value] of this) {
            Map.prototype.set.call(result, key, copyValue ? copyValue(value) : value)
        }
        result.#bucketCount = this.#bucketCount
        result.#directMasks = this.#directMasks?.slice() ?? null
        if (result.#directMasks) {
            return result
        }
        result.#orderedBuckets = this.#orderedBuckets?.slice() ?? null
        result.#blocks = new Map()
        result.#buckets = new Map()
        for (const [bucket, chain] of this.#buckets) {
            const copiedChain = []
            for (const node of chain) {
                const copy = { ...node }
                result.#blocks.set(copy.block, copy)
                copiedChain.push(copy)
            }
            result.#buckets.set(bucket, copiedChain)
        }
        return result
    }
}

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

/**
 * Applies internal edge insertion before frontier adjustment.
 *
 * The solver snapshots the fixed-link IDs in a new packed map, determines which
 * sides lack a triangle, and repairs those sides in stored-direction order.
 * @param {number[][]} geometryPositions Meshing coordinates.
 * @param {object} replayState Current replay mesh.
 * @param {Set<string>} constrainedEdges Constrained edge keys.
 * @param {function(number[][], object, Set<string>, number[]): boolean} meshLeftPolygon Rebuilds one side of a link.
 * @returns {void}
 */
export function insertReplayStateInternalEdges(geometryPositions, replayState, constrainedEdges, meshLeftPolygon) {
    const internalEdges = PackedMap.selectKeys(replayState.links, (link) => link.fixed)
    for (const id of internalEdges) {
        const link = replayState.links.get(id)
        if (!link) {
            continue
        }
        const missing = [true, true]
        for (const triangleId of link.triangleIds) {
            const triangle = replayState.triangles.get(triangleId)
            const index = triangle?.edgeIds.indexOf(id) ?? -1
            if (index >= 0) {
                missing[triangle.edgeOrientations[index] ? 0 : 1] = false
            }
        }
        if (missing[0]) {
            meshLeftPolygon(geometryPositions, replayState, constrainedEdges, [link.firstNode, link.lastNode])
        }
        if (missing[1]) {
            meshLeftPolygon(geometryPositions, replayState, constrainedEdges, [link.lastNode, link.firstNode])
        }
    }
}
