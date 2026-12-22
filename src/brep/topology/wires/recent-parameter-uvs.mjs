/**
 * Retains the UV results of the latest parameters evaluated on one pcurve adaptor.
 *
 * 2D curve evaluator point evaluation is a pure function of the adaptor and its parameter, so a retained
 * result equals a fresh evaluation and the retention policy affects only the evaluation count.
 * Polyline intersection revisits a parameter mostly within a few queries: its root stage
 * repeats the bracket ends it has just evaluated. A small first-in first-out ring of the latest
 * misses serves those repeats without a growing hash table, which allocated typed storage for
 * every polygon sample that was never read again.
 *
 * Keys are finite binary64 values other than negative zero; for these, `===` is equality of the
 * bit pattern. NaN marks an empty slot because it can never be a key.
 */
export class RecentParameterUvs {
    // Slot count of the ring. Each slot stores the key and both coordinates.
    static #CAPACITY = 8
    // Empty ring storage. Built by push so that slice() copies a packed array of unboxed doubles.
    static #EMPTY = RecentParameterUvs.#createEmptySlots(RecentParameterUvs.#CAPACITY)

    /** @type {number[]} Key, u and v of each slot at `3 * slot`, `3 * slot + 1` and `3 * slot + 2`. */
    #slots = RecentParameterUvs.#EMPTY.slice()
    /** @type {number} Offset of the slot that the next insertion overwrites. */
    #next = 0

    /**
     * Reads the retained point of a parameter as a new caller-owned array.
     * @param {number} parameter Finite parameter other than negative zero.
     * @returns {number[]|null} Fresh `[u, v]` with the stored values, or null when the parameter is not retained.
     */
    get(parameter) {
        const slots = this.#slots
        for (let offset = 0; offset < slots.length; offset += 3) {
            if (slots[offset] === parameter) {
                return [slots[offset + 1], slots[offset + 2]]
            }
        }
        return null
    }

    /**
     * Retains the point of a parameter that is not currently retained, replacing the oldest insertion
     * once the ring is full. The coordinates are copied.
     * @param {number} parameter Finite parameter other than negative zero, absent from the ring.
     * @param {number} u First UV coordinate.
     * @param {number} v Second UV coordinate.
     * @returns {void}
     */
    insert(parameter, u, v) {
        const slots = this.#slots
        const offset = this.#next
        slots[offset] = parameter
        slots[offset + 1] = u
        slots[offset + 2] = v
        this.#next = offset + 3 === slots.length ? 0 : offset + 3
    }

    /**
     * Builds the storage of an empty ring: a NaN key and zero coordinates per slot.
     * @param {number} capacity Number of slots.
     * @returns {number[]} Packed array of `3 * capacity` doubles.
     */
    static #createEmptySlots(capacity) {
        const slots = []
        for (let slot = 0; slot < capacity; slot += 1) {
            slots.push(NaN, 0, 0)
        }
        return slots
    }
}
