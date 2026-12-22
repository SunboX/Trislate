/**
 * A reusable membership set for integer IDs such as mesh nodes or links, emptied in constant time.
 *
 * Non-negative integer IDs are stamped with the current generation in a typed array that the owner keeps
 * between uses; any other value goes to an ordinary Set. `has` therefore answers exactly as a Set holding
 * the same values would, -0 and +0 included. `begin` starts a new, empty generation.
 */
export class GenerationMarks {
    // Largest ID stamped in the typed array; larger or non-integer values use the fallback Set.
    static #MAX_STAMPED_ID = 2 ** 20
    #stamps = new Uint32Array(0)
    #generation = 0
    /** @type {Set<unknown>|null} */
    #other = null

    /**
     * Starts an empty membership.
     * @returns {GenerationMarks} This instance, now empty.
     */
    begin() {
        this.#generation = (this.#generation + 1) >>> 0
        if (this.#generation === 0) {
            this.#stamps.fill(0)
            this.#generation = 1
        }
        this.#other = null
        return this
    }

    /**
     * Adds an ID.
     * @param {unknown} id ID to add.
     * @returns {void}
     */
    add(id) {
        if (!GenerationMarks.#stamped(id)) {
            this.#other ??= new Set()
            this.#other.add(id)
            return
        }
        if (id >= this.#stamps.length) {
            const grown = new Uint32Array(Math.max(id + 1, this.#stamps.length * 2, 64))
            grown.set(this.#stamps)
            this.#stamps = grown
        }
        this.#stamps[id] = this.#generation
    }

    /**
     * Reports whether an ID was added since the last `begin`.
     * @param {unknown} id ID to test.
     * @returns {boolean} Whether it is a member.
     */
    has(id) {
        if (!GenerationMarks.#stamped(id)) {
            return this.#other?.has(id) === true
        }
        return id < this.#stamps.length && this.#stamps[id] === this.#generation
    }

    /**
     * Reports whether an ID lives in the typed stamps.
     * @param {unknown} id ID to classify.
     * @returns {boolean} Whether it is an integer in [0, #MAX_STAMPED_ID].
     */
    static #stamped(id) {
        return Number.isInteger(id) && id >= 0 && id <= GenerationMarks.#MAX_STAMPED_ID
    }
}
