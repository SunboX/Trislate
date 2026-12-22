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
