/**
 * Stores exact B-spline parameter values for one fixed degree and derivative order.
 */
export class FixedBsplineParameterCache {
    #spanEntries
    #maxEntries
    #size
    #lastSpan
    #lastSpanEntries
    #lastParameter
    #lastValue

    /**
     * Creates a bounded exact-parameter cache.
     *
     * @param {number} maxEntries Maximum leaf entries retained before a complete clear.
     */
    constructor(maxEntries) {
        this.#spanEntries = new Map()
        this.#maxEntries = Math.max(1, Math.floor(Number(maxEntries) || 1))
        this.#size = 0
        this.#lastSpan = undefined
        this.#lastSpanEntries = undefined
        this.#lastParameter = undefined
        this.#lastValue = undefined
    }

    /**
     * Returns the number of exact parameter entries currently retained.
     *
     * @returns {number} Leaf entry count.
     */
    get size() {
        return this.#size
    }

    /**
     * Returns one cached value for an exact span and parameter pair.
     *
     * @param {number} span Knot span index.
     * @param {number} parameter Exact surface parameter.
     * @returns {number[]|number[][]|undefined} Cached value when present.
     */
    get(span, parameter) {
        if (span === this.#lastSpan && parameter === this.#lastParameter) {
            return this.#lastValue
        }

        const parameterEntries = span === this.#lastSpan ? this.#lastSpanEntries : this.#spanEntries.get(span)
        const value = parameterEntries?.get(parameter)
        if (value !== undefined) {
            this.#lastSpan = span
            this.#lastSpanEntries = parameterEntries
            this.#lastParameter = parameter
            this.#lastValue = value
        }
        return value
    }

    /**
     * Stores one value for an exact span and parameter pair.
     *
     * @param {number} span Knot span index.
     * @param {number} parameter Exact surface parameter.
     * @param {number[]|number[][]} value Cached basis value.
     * @returns {void}
     */
    set(span, parameter, value) {
        let parameterEntries = span === this.#lastSpan ? this.#lastSpanEntries : this.#spanEntries.get(span)
        // At capacity an overwrite keeps the other entries. Below capacity the map's size change identifies an insertion.
        if (this.#size >= this.#maxEntries && !parameterEntries?.has(parameter)) {
            this.clear()
            parameterEntries = undefined
        }
        parameterEntries ??= this.#resolveParameterEntries(span)
        const previousSize = parameterEntries.size
        parameterEntries.set(parameter, value)
        this.#size += parameterEntries.size - previousSize
        this.#lastSpan = span
        this.#lastSpanEntries = parameterEntries
        this.#lastParameter = parameter
        this.#lastValue = value
    }

    /**
     * Clears every span map and resets the leaf entry count.
     *
     * @returns {void}
     */
    clear() {
        this.#spanEntries.clear()
        this.#size = 0
        this.#lastSpan = undefined
        this.#lastSpanEntries = undefined
        this.#lastParameter = undefined
        this.#lastValue = undefined
    }

    /**
     * Resolves the mutable parameter map for one span.
     *
     * @param {number} span Knot span index.
     * @returns {Map<number, number[]|number[][]>} Mutable exact-parameter map.
     * @private
     */
    #resolveParameterEntries(span) {
        let parameterEntries = this.#spanEntries.get(span)
        if (!parameterEntries) {
            parameterEntries = new Map()
            this.#spanEntries.set(span, parameterEntries)
        }
        return parameterEntries
    }
}
