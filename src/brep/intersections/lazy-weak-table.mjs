/**
 * Identity-keyed side table that creates its WeakMap on the first write.
 *
 * A planar curve intersection owns several such tables for transitions and segment
 * endpoint positions, and most intersections never record an entry. Reads on an
 * untouched table answer undefined without allocating an ephemeron table.
 *
 * @template {object} Key
 * @template Value
 */
export class LazyWeakTable {
    /** @type {WeakMap<Key, Value>|null} */
    #entries = null

    /**
     * Reads the value recorded for one key, exactly as WeakMap.prototype.get does.
     * @param {Key} key Identity passed to set(); any other value, including a primitive, has no entry.
     * @returns {Value|undefined} Recorded value, or undefined when the key was never set.
     */
    get(key) {
        return this.#entries === null ? undefined : this.#entries.get(key)
    }

    /**
     * Records a value for one key and creates the backing WeakMap on first use.
     * @param {Key} key Identity that owns the value; held weakly.
     * @param {Value} value Value returned by later get() calls with the same key.
     * @returns {void}
     * @throws {TypeError} When `key` cannot be held weakly, as WeakMap.prototype.set does.
     */
    set(key, value) {
        if (this.#entries === null) {
            this.#entries = new WeakMap()
        }
        this.#entries.set(key, value)
    }
}
