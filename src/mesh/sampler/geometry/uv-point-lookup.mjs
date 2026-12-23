/**
 * Indexes a caller-owned, append-only UV registry without changing its coincidence predicate.
 * Mesh vertex index also uses a spatial grid broad phase before vertex proximity test.
 * Cells here are four predicate radii wide. Below 2^48 cells, division error is less
 * than 1/16 cell, so every point less than one radius away lies in a neighboring cell.
 * Unsafe/non-finite coordinates use the original complete scan instead.
 * @param {number[][]} positions Stable coordinates, appended only through add().
 * @param {number} toleranceU Existing U predicate radius.
 * @param {number} toleranceV Existing V predicate radius.
 * @returns {{add: function(number): void, visit: function(number[], function(number): boolean): boolean}} Candidate visitor.
 */
export function createUvPointLookup(positions, toleranceU, toleranceV) {
    const widthU = toleranceU * 4
    const widthV = toleranceV * 4
    const cells = new Map()
    const unindexed = []
    /**
     * Resolves safely bounded cell coordinates, retaining a complete-scan fallback.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {number[]|null} Value, or null when unavailable.
     */
    function cell(uv) {
        if (!Array.isArray(uv) || uv.length !== 2 || !(widthU > 0) || !(widthV > 0)) {
            return null
        }
        const u = uv[0] / widthU
        const v = uv[1] / widthV
        return Number.isFinite(u) && Number.isFinite(v) && Math.abs(u) < 2 ** 48 && Math.abs(v) < 2 ** 48
            ? [Math.floor(u), Math.floor(v)]
            : null
    }
    /**
     * Adds a coordinate after the caller has appended it to its registry.
     * @param {number} index Zero-based index in the current sequence.
     * @returns {void}
     */
    function add(index) {
        const location = cell(positions[index])
        if (!location) {
            unindexed.push(index)
            return
        }
        // Spatial grid hashes integer cell coordinates. Keep them as
        // independent numeric keys instead of allocating a joined string for
        // every add and every neighboring-cell probe. No coordinates are packed
        // or rounded; the conservative cell bounds and visit order stay intact.
        let row = cells.get(location[1])
        if (!row) {
            row = new Map()
            cells.set(location[1], row)
        }
        let ids = row.get(location[0])
        if (!ids) {
            ids = []
            row.set(location[0], ids)
        }
        ids.push(index)
    }
    /**
     * Visits conservative candidates; only the caller's exact predicate can accept one.
     * @param {unknown} uv Point in the support surface’s UV parameter space.
     * @param {(...args: unknown[]) => unknown} accept Accept used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    function visit(uv, accept) {
        const location = cell(uv)
        if (!location) {
            for (let index = 0; index < positions.length; index += 1) {
                if (accept(index)) {
                    return true
                }
            }
            return false
        }
        for (const index of unindexed) {
            if (accept(index)) {
                return true
            }
        }
        for (let v = location[1] - 1; v <= location[1] + 1; v += 1) {
            const row = cells.get(v)
            if (!row) {
                continue
            }
            for (let u = location[0] - 1; u <= location[0] + 1; u += 1) {
                for (const index of row.get(u) ?? []) {
                    if (accept(index)) {
                        return true
                    }
                }
            }
        }
        return false
    }
    positions.forEach((uv, index) => add(index))
    return { add, visit }
}

/**
 * Precomputes the existing replay's strict 1e-9 duplicate-coordinate gate for a fixed registry.
 * IDs and coordinates are never merged: this only accelerates the earlier-node scan.
 * @param {number[][]} positions Immutable coordinates during one insertion batch.
 * @param {function(number[], number[]): boolean} pointsEqual Existing authoritative predicate.
 * @returns {Set<number>} IDs with an earlier coincident coordinate.
 */
export function collectEarlierDuplicateUvIds(positions, pointsEqual) {
    return EarlierDuplicateUvScan.collect(positions, pointsEqual)
}

/**
 * Allocation-lean equivalent of `createUvPointLookup(positions, 1e-9, 1e-9)` followed by one
 * `visit(point, index < pointIndex && pointsEqual(...))` per point.
 *
 * The scan inserts each point after querying it, so the grid only ever holds earlier ids. The
 * original lookup held every id but rejected `index >= pointIndex` before calling the predicate,
 * so the predicate sees the same candidates in the same order: unindexed ids ascending, then
 * cell rows v-1..v+1, columns u-1..u+1, ids ascending within a cell. Cell coordinates use the
 * same binary64 division, finiteness test, 2^48 bound, and Math.floor as createUvPointLookup.
 * Integer cells are hashed into an open-addressing table whose slots chain ids through `#next`
 * instead of allocating one Map per row, one array per cell, and two cell arrays per point.
 * Typed scratch storage is reused only within one synchronous call; a reentrant call through
 * the predicate takes a fresh instance.
 */
class EarlierDuplicateUvScan {
    /** @type {number} Cell width: four strict 1e-9 predicate radii, as createUvPointLookup computes it. */
    static #width = 1e-9 * 4
    /** @type {EarlierDuplicateUvScan|null} Scratch instance not currently used by a running scan. */
    static #idle = null
    /** @type {Float64Array} Integer U cell per id, valid only for indexed ids. */
    #cellU = new Float64Array(0)
    /** @type {Float64Array} Integer V cell per id, valid only for indexed ids. */
    #cellV = new Float64Array(0)
    /** @type {Int32Array} One-based next id in the same cell chain, 0 at the chain end. */
    #next = new Int32Array(0)
    /** @type {Int32Array} One-based first id of the chain stored in each slot, 0 for an empty slot. */
    #slotHead = new Int32Array(0)
    /** @type {Int32Array} One-based last id of the chain stored in each slot, valid when its head is set. */
    #slotTail = new Int32Array(0)

    /**
     * Collects ids whose coordinate coincides with an earlier coordinate under `pointsEqual`.
     * @param {number[][]} positions Immutable coordinates during the call.
     * @param {function(number[], number[]): boolean} pointsEqual Pure authoritative predicate.
     * @returns {Set<number>} Fresh set of duplicate ids, inserted in ascending order.
     */
    static collect(positions, pointsEqual) {
        const scan = EarlierDuplicateUvScan.#idle ?? new EarlierDuplicateUvScan()
        EarlierDuplicateUvScan.#idle = null
        try {
            return scan.#run(positions, pointsEqual)
        } finally {
            EarlierDuplicateUvScan.#idle = scan
        }
    }

    /**
     * Ensures per-id and slot storage for `count` ids and returns the slot count for this call.
     * @param {number} count Number of ids in the registry.
     * @returns {number} Power-of-two slot count, at least twice `count`, with all heads cleared.
     */
    #reserve(count) {
        if (this.#cellU.length < count) {
            const size = Math.max(count, this.#cellU.length * 2)
            this.#cellU = new Float64Array(size)
            this.#cellV = new Float64Array(size)
            this.#next = new Int32Array(size)
        }
        let slots = 16
        while (slots < count * 2) {
            slots *= 2
        }
        if (this.#slotHead.length < slots) {
            this.#slotHead = new Int32Array(slots)
            this.#slotTail = new Int32Array(slots)
        } else {
            this.#slotHead.fill(0, 0, slots)
        }
        return slots
    }

    /**
     * Finds the slot holding cell (u, v), or the empty slot where it would be inserted.
     * @param {number} u Integer U cell coordinate below 2^48 in magnitude.
     * @param {number} v Integer V cell coordinate below 2^48 in magnitude.
     * @param {number} mask Slot count minus one.
     * @returns {number} Slot index.
     */
    #slot(u, v, mask) {
        // The hash only spreads cells; equality always compares the full binary64 cell values.
        let hash = Math.imul(u | 0, 0x9e3779b1) ^ Math.imul(v | 0, 0x85ebca77)
        hash ^= hash >>> 15
        let slot = hash & mask
        const slotHead = this.#slotHead
        for (;;) {
            const head = slotHead[slot]
            if (head === 0 || (this.#cellU[head - 1] === u && this.#cellV[head - 1] === v)) {
                return slot
            }
            slot = (slot + 1) & mask
        }
    }

    /**
     * Runs the ordered earlier-duplicate scan.
     * @param {number[][]} positions Immutable coordinates during the call.
     * @param {function(number[], number[]): boolean} pointsEqual Pure authoritative predicate.
     * @returns {Set<number>} Fresh set of duplicate ids, inserted in ascending order.
     */
    #run(positions, pointsEqual) {
        const count = positions.length
        const mask = this.#reserve(count) - 1
        const width = EarlierDuplicateUvScan.#width
        const cellU = this.#cellU
        const cellV = this.#cellV
        const next = this.#next
        const slotHead = this.#slotHead
        const slotTail = this.#slotTail
        /** @type {number[]} Earlier ids without a safe cell, ascending. */
        const unindexed = []
        const duplicates = new Set()
        for (let pointIndex = 0; pointIndex < count; pointIndex += 1) {
            const point = positions[pointIndex]
            let indexed = false
            let u = 0
            let v = 0
            if (Array.isArray(point) && point.length === 2) {
                const scaledU = point[0] / width
                const scaledV = point[1] / width
                if (Number.isFinite(scaledU) && Number.isFinite(scaledV) && Math.abs(scaledU) < 2 ** 48 && Math.abs(scaledV) < 2 ** 48) {
                    u = Math.floor(scaledU)
                    v = Math.floor(scaledV)
                    indexed = true
                }
            }
            let duplicate = false
            if (!indexed) {
                // Unsafe cell: createUvPointLookup falls back to a complete scan.
                for (let index = 0; index < pointIndex; index += 1) {
                    if (pointsEqual(point, positions[index])) {
                        duplicate = true
                        break
                    }
                }
                unindexed.push(pointIndex)
            } else {
                for (let item = 0; item < unindexed.length && !duplicate; item += 1) {
                    if (pointsEqual(point, positions[unindexed[item]])) {
                        duplicate = true
                    }
                }
                for (let neighborV = v - 1; neighborV <= v + 1 && !duplicate; neighborV += 1) {
                    for (let neighborU = u - 1; neighborU <= u + 1 && !duplicate; neighborU += 1) {
                        for (let id = slotHead[this.#slot(neighborU, neighborV, mask)]; id !== 0; id = next[id - 1]) {
                            if (pointsEqual(point, positions[id - 1])) {
                                duplicate = true
                                break
                            }
                        }
                    }
                }
                cellU[pointIndex] = u
                cellV[pointIndex] = v
                next[pointIndex] = 0
                const slot = this.#slot(u, v, mask)
                if (slotHead[slot] === 0) {
                    slotHead[slot] = pointIndex + 1
                } else {
                    next[slotTail[slot] - 1] = pointIndex + 1
                }
                slotTail[slot] = pointIndex + 1
            }
            if (duplicate) {
                duplicates.add(pointIndex)
            }
        }
        return duplicates
    }
}

/**
 * Resolves one exact point projection through a caller-owned import cache.
 *
 * Bounding and same-parameter phases can project the same boundary point onto the same
 * surface independently. Retaining only the final UV pair lets those phases share the expensive
 * nearest-point result without extending the lifetime of B-spline evaluator workspaces.
 *
 * @param {Map<string, number[]>|null|undefined} cache Caller-owned exact projection cache.
 * @param {string|null|undefined} surfaceKey Stable surface identity inside the current import.
 * @param {number[]} point Exact model-space point.
 * @param {() => number[]} project Projection callback used on a cache miss.
 * @returns {number[]} Independently owned projected UV coordinates.
 */
export function resolveCachedSurfacePointProjection(cache, surfaceKey, point, project) {
    const cacheKey = cache instanceof Map ? resolveSurfacePointProjectionCacheKey(surfaceKey, point) : null
    if (cacheKey !== null && cache.has(cacheKey)) {
        return cache.get(cacheKey).slice()
    }

    const projection = project()
    const result = Array.isArray(projection) ? projection.slice() : projection
    if (cacheKey !== null && Array.isArray(result)) {
        cache.set(cacheKey, result.slice())
    }
    return result
}

/**
 * Builds one round-trip-safe exact surface-point cache key.
 *
 * @param {string|null|undefined} surfaceKey Stable surface identity.
 * @param {number[]} point Exact model-space point.
 * @returns {string|null} Exact cache key, or `null` for incomplete inputs.
 * @private
 */
function resolveSurfacePointProjectionCacheKey(surfaceKey, point) {
    if (typeof surfaceKey !== 'string' || surfaceKey.length === 0 || !Array.isArray(point) || point.length < 3) {
        return null
    }

    const coordinates = point.slice(0, 3).map(resolveExactCoordinateKey)
    if (coordinates.some((coordinate) => coordinate === null)) {
        return null
    }
    return `${surfaceKey}|point:${coordinates.join(':')}`
}

/**
 * Formats one exact finite coordinate while preserving signed zero.
 *
 * @param {number} value Numeric coordinate.
 * @returns {string|null} Round-trip-safe coordinate key.
 * @private
 */
function resolveExactCoordinateKey(value) {
    const coordinate = Number(value)
    if (!Number.isFinite(coordinate)) {
        return null
    }
    return Object.is(coordinate, -0) ? '-0' : coordinate.toPrecision(17)
}
