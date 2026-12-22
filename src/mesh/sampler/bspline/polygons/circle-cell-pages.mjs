/** Indexes cell membership by numeric circumcircle test page, retaining increasing registration order. */
export class CircleCellPages {
    /** @type {Map<number[], import('./types.mjs').CircleCellMembership>} */
    #cells = new Map()
    /** @type {Array<import('./types.mjs').CirclePageBounds|undefined>} */
    #summaries = []
    #blocks

    /**
     * Creates a private view of the coefficient pages owned by one circle selector.
     * @param {Float64Array[]} blocks circumcircle test coefficient blocks of 64 elements, each with U, V, radius and squared radius.
     */
    constructor(blocks) {
        this.#blocks = blocks
    }

    /**
     * Reports whether a cell list is indexed by these pages.
     * @param {number[]} ids Physical cell list.
     * @returns {boolean} Whether the list has page membership from an earlier inspection.
     */
    has(ids) {
        return this.#cells.has(ids)
    }

    /**
     * Invalidates a single page after a circle is bound or deleted.
     * @param {number} id Changed circumcircle test element ID.
     * @returns {void}
     */
    invalidate(id) {
        this.#summaries[id >>> 6] = undefined
    }

    /**
     * Resolves the active bits and conservative circle bounds for one coefficient page.
     * @param {number} page Element ID divided by 64 and truncated.
     * @returns {import('./types.mjs').CirclePageBounds} Two active masks, the center box and the largest squared radius of live circles.
     */
    #summary(page) {
        let summary = this.#summaries[page]
        if (summary) {
            return summary
        }
        let low = 0
        let high = 0
        let uMin = Infinity
        let vMin = Infinity
        let uMax = -Infinity
        let vMax = -Infinity
        let maxR2 = 0
        const values = this.#blocks[page]
        if (values) {
            for (let i = 0; i < 64; i++) {
                const offset = i * 4
                const r = values[offset + 2]
                if (r <= 0) {
                    continue
                }
                if (i < 32) {
                    low |= 1 << i
                } else {
                    high |= 1 << (i - 32)
                }
                uMin = Math.min(uMin, values[offset])
                uMax = Math.max(uMax, values[offset])
                vMin = Math.min(vMin, values[offset + 1])
                vMax = Math.max(vMax, values[offset + 1])
                maxR2 = Math.max(maxR2, values[offset + 3])
            }
        }
        summary = { low, high, uMin, vMin, uMax, vMax, maxR2 }
        this.#summaries[page] = summary
        return summary
    }

    /**
     * Inspects an exclusively owned, increasing-ID cell in newest-first traversal order.
     * Circumcircle test purges a deleted binding on its next visit to this cell. Each visit intersects
     * the two membership masks with the active circle slots, including pages that pass no geometry test.
     * @param {number[]} ids Physical oldest-first registrations of this cell; additions append to this list.
     * @param {number} u Query U in generated meshing coordinates.
     * @param {number} v Query V in generated meshing coordinates.
     * @param {number} tolerance Squared selection tolerance.
     * @returns {number[]|null} Shot circle IDs, newest first, or null if a diagnostic binder registered an ID out of order.
     */
    select(ids, u, v, tolerance) {
        let cell = this.#cells.get(ids)
        if (!cell) {
            cell = { size: 0, pages: [], purged: 0 }
            this.#cells.set(ids, cell)
        }
        const pages = cell.pages
        let tail = pages.at(-1)
        for (let i = cell.size; i < ids.length; i++) {
            const id = ids[i]
            // A reentrant binder can register another circle while copying the diagnostic node triplet.
            // Only increasing physical registrations have the same order as a descending mask traversal.
            if (i > 0 && id <= ids[i - 1]) {
                cell.size = i
                return null
            }
            const number = id >>> 6
            if (tail?.number !== number) {
                tail = { number, low: 0, high: 0 }
                pages.push(tail)
            }
            if ((id & 63) < 32) {
                tail.low |= 1 << (id & 31)
            } else {
                tail.high |= 1 << (id & 31)
            }
        }
        cell.size = ids.length
        const selected = []
        for (let i = pages.length - 1; i >= 0; i--) {
            const page = pages[i]
            if ((page.low | page.high) === 0) {
                continue
            }
            const bounds = this.#summary(page.number)
            let removedLow = page.low & ~bounds.low
            let removedHigh = page.high & ~bounds.high
            if ((removedLow | removedHigh) !== 0) {
                page.high &= bounds.high
                page.low &= bounds.low
                while (removedLow !== 0) {
                    cell.purged++
                    removedLow &= removedLow - 1
                }
                while (removedHigh !== 0) {
                    cell.purged++
                    removedHigh &= removedHigh - 1
                }
            }
            const dx = Math.max(0, bounds.uMin - u, u - bounds.uMax)
            const dy = Math.max(0, bounds.vMin - v, v - bounds.vMax)
            // Squared distance to a box containing every center is a lower bound. Subtracting the
            // greatest stored radius squared therefore rejects only pages with no acceptable circle.
            if (dx * dx + dy * dy - bounds.maxR2 > tolerance) {
                continue
            }
            const values = this.#blocks[page.number]
            for (let half = 1; half >= 0; half--) {
                let bits = half ? page.high : page.low
                while (bits !== 0) {
                    const bit = 31 - Math.clz32(bits)
                    bits ^= 1 << bit
                    const slot = half * 32 + bit
                    const offset = slot * 4
                    const du = u - values[offset]
                    const dv = v - values[offset + 1]
                    if (du * du + dv * dv - values[offset + 3] <= tolerance) {
                        selected.push(page.number * 64 + slot)
                    }
                }
            }
        }
        // Keep the memory consumed by purged registrations bounded over long insertion sequences.
        if (cell.purged * 2 >= cell.size) {
            CircleCellPages.#materialize(ids, cell)
            this.#cells.delete(ids)
        }
        return selected
    }

    /**
     * Materializes the cell lists after all previous purges, preserving any unqueried appended tail.
     * @returns {void}
     */
    flush() {
        for (const [ids, cell] of this.#cells) {
            CircleCellPages.#materialize(ids, cell)
        }
        this.#cells.clear()
    }

    /**
     * Applies the last inspection before reusing a list or exposing it to callers.
     * @param {number[]} ids Physical oldest-first registrations.
     * @param {import('./types.mjs').CircleCellMembership} cell Cell membership up to its last inspection.
     * @returns {void}
     */
    static #materialize(ids, cell) {
        if (cell.purged === 0) {
            return
        }
        let count = 0
        for (const page of cell.pages) {
            for (let half = 0; half < 2; half++) {
                let bits = half ? page.high : page.low
                while (bits !== 0) {
                    const bit = 31 - Math.clz32(bits & -bits)
                    ids[count++] = page.number * 64 + half * 32 + bit
                    bits &= bits - 1
                }
            }
        }
        ids.copyWithin(count, cell.size)
        ids.length -= cell.purged
    }
}
