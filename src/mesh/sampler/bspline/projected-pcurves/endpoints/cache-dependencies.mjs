/** Captures endpoint cache reads and checks them against current projection dependencies. */
export class EndpointCacheDependencies {
    static #activeReads = null

    /**
     * Collects the endpoint cache reads made by one chord fit.
     * @param {function(): object|null} generate Instrumented B-spline projector.
     * @returns {{pcurve: object|null, reads: object[]|null}} Result and independently owned dependency observations.
     */
    static collectCacheReads(generate) {
        const previous = EndpointCacheDependencies.#activeReads
        const reads = []
        EndpointCacheDependencies.#activeReads = reads
        try {
            return { pcurve: generate(), reads: reads.safe === false ? null : reads }
        } finally {
            EndpointCacheDependencies.#activeReads = previous
        }
    }

    /**
     * Records the UV hint selected by an ordered endpoint search. Only a previous
     * endpoint whose squared 3D distance falls strictly below the current squared
     * tolerance can supply the hint.
     * @param {number[]} point Actual working-unit 3D curve probe.
     * @param {number} toleranceSquared Tolerance after all previous probe gaps.
     * @param {{uv: number[]}|null|undefined} cached First matching endpoint-cache entry, or nullish on a miss.
     * @param {0|1|null} seedIndex Endpoint hint to fall back to, or null for a periodic interior probe.
     * @param {number[]|null|undefined} seed Original hint when no cache entry matches.
     * @returns {void}
     */
    static recordCacheRead(point, toleranceSquared, cached, seedIndex, seed) {
        if (!EndpointCacheDependencies.#activeReads) {
            return
        }
        const uv = cached ? cached.uv : seed
        if (
            point.length !== 3 ||
            !Number.isFinite(point[0]) ||
            !Number.isFinite(point[1]) ||
            !Number.isFinite(point[2]) ||
            !Number.isFinite(toleranceSquared) ||
            (uv != null && (!Array.isArray(uv) || uv.length !== 2 || !Number.isFinite(uv[0]) || !Number.isFinite(uv[1])))
        ) {
            EndpointCacheDependencies.#activeReads.safe = false
            return
        }
        EndpointCacheDependencies.#activeReads.push({ point: point.slice(), toleranceSquared, seedIndex, uv: uv?.slice() ?? null })
    }

    /**
     * Applies only the recorded ordered cache searches. Identical answers make every
     * subsequent projection and tolerance update identical; unrelated cache entries
     * cannot affect the generated 2D curve. Raw endpoint seeds remain ordinary key inputs.
     * @param {{point: number[], toleranceSquared: number, seedIndex: 0|1|null, uv: number[]|null}[]} reads Ordered lookup observations.
     * @param {{point: number[], uv: number[]}[]|null|undefined} cache Incoming endpoint-cache entries in their search order.
     * @param {(number[]|null)[]|null|undefined} seeds Original endpoint hints from the exact key.
     * @returns {boolean} Whether every effective hint is unchanged, including signed zero.
     */
    static matchesCacheReads(reads, cache, seeds) {
        for (const read of reads) {
            const cached = cache?.find(
                (entry) => read.point.reduce((sum, value, axis) => sum + (value - entry.point[axis]) ** 2, 0) < read.toleranceSquared
            )
            const uv = cached ? cached.uv : read.seedIndex === null ? null : seeds?.[read.seedIndex]
            if (!read.uv) {
                if (uv != null) {
                    return false
                }
            } else if (!Array.isArray(uv) || uv.length !== 2 || !Object.is(uv[0], read.uv[0]) || !Object.is(uv[1], read.uv[1])) {
                return false
            }
        }
        return true
    }
}
