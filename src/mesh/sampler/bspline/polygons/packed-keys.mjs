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
