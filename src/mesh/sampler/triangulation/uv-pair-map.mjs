/**
 * Maps a UV coordinate pair to a value with exactly the key equality of a `${u},${v}` string key.
 *
 * For two number coordinates the string forms are equal exactly when each coordinate pair is equal
 * under SameValueZero: Number#toString prints distinct doubles differently, except that -0 and +0 both
 * print "0", and every NaN prints "NaN". Number pairs therefore live in an open-addressing table on
 * typed arrays, which formats no strings. Any other coordinate (undefined, null,...) keeps its string
 * key in an ordinary Map. Such a string never equals the string of a number pair, so a key is stored in
 * exactly one of the two places and lookups agree with the former string-keyed Map. The one exception is
 * a non-number coordinate that formats like a number, such as the string "1"; callers pass numbers,
 * undefined or null, for which the equivalence is exact.
 *
 * @template T
 */
export class UvPairMap {
    // Scratch view that exposes the bits of one double for hashing.
    static #bits = new Float64Array(1)
    static #words = new Uint32Array(UvPairMap.#bits.buffer)

    /** @type {Float64Array} */
    #us
    /** @type {Float64Array} */
    #vs
    /** @type {T[]} */
    #values = []
    /** @type {Int32Array} Entry index per bucket, -1 for an empty bucket. */
    #slots
    #count = 0
    /** @type {Map<string, T>|null} */
    #other = null

    /**
     * Creates an empty map.
     * @param {number} [capacity=16] Expected number of number-pair entries before the first growth.
     */
    constructor(capacity = 16) {
        let entries = 16
        while (entries < capacity) {
            entries *= 2
        }
        this.#us = new Float64Array(entries)
        this.#vs = new Float64Array(entries)
        this.#slots = new Int32Array(entries * 2).fill(-1)
    }

    /**
     * Number of stored pairs.
     * @returns {number} Entry count of both stores.
     */
    get size() {
        return this.#count + (this.#other?.size ?? 0)
    }

    /**
     * Removes every entry while keeping the allocated storage for reuse.
     * @returns {void}
     */
    clear() {
        if (this.#count !== 0) {
            this.#slots.fill(-1)
            this.#values.length = 0
            this.#count = 0
        }
        this.#other = null
    }

    /**
     * Reads the value stored for a pair.
     * @param {unknown} u First coordinate.
     * @param {unknown} v Second coordinate.
     * @returns {T|undefined} Stored value, or undefined when the pair is absent.
     */
    get(u, v) {
        if (typeof u !== 'number' || typeof v !== 'number') {
            return this.#other?.get(`${u},${v}`)
        }
        const entry = this.#find(u, v)
        return entry < 0 ? undefined : this.#values[entry]
    }

    /**
     * Reports whether a pair is stored.
     * @param {unknown} u First coordinate.
     * @param {unknown} v Second coordinate.
     * @returns {boolean} Whether the pair has an entry, whatever its value.
     */
    has(u, v) {
        if (typeof u !== 'number' || typeof v !== 'number') {
            return this.#other?.has(`${u},${v}`) === true
        }
        return this.#find(u, v) >= 0
    }

    /**
     * Stores a value for a pair unless the pair already has one, like `if (!map.has(key)) map.set(key, value)`.
     * @param {unknown} u First coordinate.
     * @param {unknown} v Second coordinate.
     * @param {T} value Value stored for a new pair.
     * @returns {boolean} Whether the pair was new.
     */
    setIfAbsent(u, v, value) {
        if (typeof u !== 'number' || typeof v !== 'number') {
            const key = `${u},${v}`
            this.#other ??= new Map()
            if (this.#other.has(key)) {
                return false
            }
            this.#other.set(key, value)
            return true
        }
        if (this.#find(u, v) >= 0) {
            return false
        }
        if ((this.#count + 1) * 2 > this.#slots.length) {
            this.#grow()
        }
        const entry = this.#count++
        this.#us[entry] = u
        this.#vs[entry] = v
        this.#values[entry] = value
        this.#link(entry, UvPairMap.#hash(u, v))
        return true
    }

    /**
     * Finds the entry of a number pair.
     * @param {number} u First coordinate.
     * @param {number} v Second coordinate.
     * @returns {number} Entry index, or -1 when absent.
     */
    #find(u, v) {
        const slots = this.#slots
        const mask = slots.length - 1
        let slot = UvPairMap.#hash(u, v) & mask
        for (let entry = slots[slot]; entry >= 0; entry = slots[slot]) {
            if (UvPairMap.#same(this.#us[entry], u) && UvPairMap.#same(this.#vs[entry], v)) {
                return entry
            }
            slot = (slot + 1) & mask
        }
        return -1
    }

    /**
     * Places an entry in the first free bucket of its probe sequence.
     * @param {number} entry Entry index.
     * @param {number} hash Unsigned hash of its pair.
     * @returns {void}
     */
    #link(entry, hash) {
        const slots = this.#slots
        const mask = slots.length - 1
        let slot = hash & mask
        while (slots[slot] >= 0) {
            slot = (slot + 1) & mask
        }
        slots[slot] = entry
    }

    /**
     * Doubles the entry storage and rebuilds the buckets.
     * @returns {void}
     */
    #grow() {
        const entries = this.#us.length * 2
        const us = new Float64Array(entries)
        us.set(this.#us)
        const vs = new Float64Array(entries)
        vs.set(this.#vs)
        this.#us = us
        this.#vs = vs
        this.#slots = new Int32Array(entries * 2).fill(-1)
        for (let entry = 0; entry < this.#count; entry += 1) {
            this.#link(entry, UvPairMap.#hash(us[entry], vs[entry]))
        }
    }

    /**
     * Compares two coordinates under SameValueZero.
     * @param {number} stored Stored coordinate.
     * @param {number} query Queried coordinate.
     * @returns {boolean} Whether both are equal numbers, either zero, or both NaN.
     */
    static #same(stored, query) {
        return stored === query || (stored !== stored && query !== query)
    }

    /**
     * Hashes a number pair consistently with SameValueZero: both zeros hash alike and every NaN hashes alike.
     * @param {number} u First coordinate.
     * @param {number} v Second coordinate.
     * @returns {number} Unsigned 32-bit hash.
     */
    static #hash(u, v) {
        return (Math.imul(UvPairMap.#coordinateHash(u), 0x9e3779b1) ^ UvPairMap.#coordinateHash(v)) >>> 0
    }

    /**
     * Mixes the bits of one canonical coordinate.
     * @param {number} value Coordinate.
     * @returns {number} Signed 32-bit hash; zero and NaN map to fixed values.
     */
    static #coordinateHash(value) {
        if (value === 0 || value !== value) {
            return value === 0 ? 0 : 0x7ff80000
        }
        UvPairMap.#bits[0] = value
        let hash = Math.imul(UvPairMap.#words[0] ^ (UvPairMap.#words[1] >>> 7), 0x85ebca77) ^ UvPairMap.#words[1]
        hash ^= hash >>> 15
        hash = Math.imul(hash, 0x2c1b3c6d)
        return hash ^ (hash >>> 12)
    }
}
