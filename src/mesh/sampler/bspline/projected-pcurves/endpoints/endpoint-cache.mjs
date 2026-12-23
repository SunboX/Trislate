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

const PERIOD = Math.PI * 2

/**
 * Finds the period containing the saved U coordinate of the preceding curve.
 * Only that period affects the first sample. Shifting by one period at a time
 * preserves the rounding of the projection walk.
 * @param {number} u Angular coordinate of the saved starting endpoint.
 * @returns {number} Lower limit of its period.
 */
export function resolveSavedPeriodStart(u) {
    let minimum = 0
    let maximum = PERIOD
    while (minimum > u) {
        minimum -= PERIOD
        maximum -= PERIOD
    }
    while (maximum < u) {
        minimum += PERIOD
        maximum += PERIOD
    }
    return minimum
}

// Chord fitting and corner projection use strict squared-distance tests.
// Squaring the binary64 value 1e-7 yields one ULP less than the decimal 1e-14.
export const SQUARED_LINEAR_COINCIDENCE_TOLERANCE = 1e-7 * 1e-7

/**
 * Resolves the clamped surface-corner cache used before global projection.
 *
 * Cache only corners where the boundary multiplicity on each axis is at least
 * the corresponding degree plus one. The corner pole supplies the 3D position,
 * and its exact UV seeds the next projection. A point close to only one
 * non-periodic boundary keeps the residual from the extrema search.
 *
 * @param {object} surface Hosting B-spline surface descriptor in working units.
 * @param {number[]} point Source curve point in working units.
 * @param {number|undefined} precision Projection tolerance in working units. Defaults to linear tolerance.
 * @returns {number[]|null} Exact corner UV or `null` when the cache does not own the point.
 * @private
 */
export function resolveBsplineSurfaceCornerProjection(surface, point, precision) {
    const uMultiplicities = surface?.uMultiplicities ?? []
    const vMultiplicities = surface?.vMultiplicities ?? []
    const uClamped = [
        Number(uMultiplicities[0]) >= Number(surface?.uDegree) + 1,
        Number(uMultiplicities.at(-1)) >= Number(surface?.uDegree) + 1
    ]
    const vClamped = [
        Number(vMultiplicities[0]) >= Number(surface?.vDegree) + 1,
        Number(vMultiplicities.at(-1)) >= Number(surface?.vDegree) + 1
    ]
    let toleranceSquared = (Number(precision) || 1e-7) ** 2
    if (toleranceSquared > 1 || toleranceSquared < SQUARED_LINEAR_COINCIDENCE_TOLERANCE) {
        toleranceSquared = SQUARED_LINEAR_COINCIDENCE_TOLERANCE
    }

    for (let vSide = 0; vSide < 2; vSide += 1) {
        if (!vClamped[vSide]) {
            continue
        }
        for (let uSide = 0; uSide < 2; uSide += 1) {
            if (!uClamped[uSide]) {
                continue
            }
            const uv = [surface.uDomain[uSide], surface.vDomain[vSide]]
            const uPoleIndex = uSide === 0 ? 0 : surface.controlPoints.length - 1
            const vPoleIndex = vSide === 0 ? 0 : surface.controlPoints[uPoleIndex].length - 1
            const corner = surface.controlPoints[uPoleIndex][vPoleIndex]
            const distanceSquared =
                (corner[0] - point[0]) * (corner[0] - point[0]) +
                (corner[1] - point[1]) * (corner[1] - point[1]) +
                (corner[2] - point[2]) * (corner[2] - point[2])
            if (distanceSquared < toleranceSquared) {
                return uv
            }
        }
    }

    return null
}
