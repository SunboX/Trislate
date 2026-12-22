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
