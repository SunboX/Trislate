import { resolveSurfaceCacheSpans, resolveSurfaceCacheSpansAt } from '../evaluation/surface-cache-span-state.mjs'

/**
 * Retains only point evaluation span state and coefficients for one surface adaptor.
 * A short edge validation pass needs neither basis/derivative caches nor
 * projection/iso workspaces. Each validation owns an independent instance.
 */
export class SurfacePointAdaptorContext {
    // Match the general evaluator's bounded polynomial retention policy. The limit
    // controls scratch storage only; evicted coefficients are rebuilt identically.
    static #POLYNOMIAL_ENTRY_LIMIT = 256

    #surface
    #spans = null
    #polynomials = new Map()
    #entryCount = 0

    /**
     * Creates one independent point-only surface adaptor.
     * @param {object} surface Read-only support during the synchronous validation.
     */
    constructor(surface) {
        this.#surface = surface
    }

    /**
     * Resolves this adaptor only for its own supporting surface.
     * @param {object} surface Requested support.
     * @returns {SurfacePointAdaptorContext|null} Point state or no context for a different surface.
     */
    resolveSurface(surface) {
        return surface === this.#surface ? this : null
    }

    /**
     * Applies the same curve span cache parameters validity history as the general context.
     * @param {number} u Normalized U parameter.
     * @param {number} v Normalized V parameter.
     * @returns {number[]} Flat-knot span pair.
     */
    resolveAdaptorSpans(u, v) {
        this.#spans = resolveSurfaceCacheSpans(this.#surface, u, v, this.#spans)
        return this.#spans
    }

    /**
     * Advances the same span history as {@link SurfacePointAdaptorContext#resolveAdaptorSpans}
     * for U and V read from packed storage, so neither double crosses the call boxed.
     * @param {Float64Array} parameters Normalized U at index 0 and V at index 1.
     * @returns {number[]} Flat-knot span pair.
     */
    resolveAdaptorSpansAt(parameters) {
        this.#spans = resolveSurfaceCacheSpansAt(this.#surface, parameters, this.#spans)
        return this.#spans
    }

    /**
     * Reads exact coefficients without changing scalar adaptor span state.
     * @param {number} uSpan U interval.
     * @param {number} vSpan V interval.
     * @returns {object|undefined} Prepared coefficient block.
     */
    getPolynomialEntry(uSpan, vSpan) {
        return this.#polynomials.get(uSpan)?.get(vSpan)
    }

    /**
     * Retains one exact immutable span polynomial within the scratch allowance.
     * @param {number} uSpan U interval.
     * @param {number} vSpan V interval.
     * @param {object} entry Prepared coefficient block.
     * @returns {void}
     */
    setPolynomialEntry(uSpan, vSpan, entry) {
        let entries = this.#polynomials.get(uSpan)
        if (entries?.has(vSpan)) {
            entries.set(vSpan, entry)
            return
        }
        if (this.#entryCount >= SurfacePointAdaptorContext.#POLYNOMIAL_ENTRY_LIMIT) {
            this.clearPolynomialEntries()
            entries = undefined
        }
        if (!entries) {
            this.#polynomials.set(uSpan, (entries = new Map()))
        }
        entries.set(vSpan, entry)
        this.#entryCount++
    }

    /**
     * Drops coefficient blocks without resetting the adaptor's span history.
     * @returns {void}
     */
    clearPolynomialEntries() {
        this.#polynomials.clear()
        this.#entryCount = 0
    }
}
