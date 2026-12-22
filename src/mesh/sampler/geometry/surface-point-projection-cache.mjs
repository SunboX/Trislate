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
