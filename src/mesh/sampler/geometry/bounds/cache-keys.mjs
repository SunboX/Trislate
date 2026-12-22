/** Resolves cache keys for tolerance, projected gap, and surface descriptors. */
export class GeometryBoundsCacheKeys {
    // Last budget and precision with their texts. Every owner of one shape asks for the same pair.
    static #lastDeflection = NaN
    static #lastDeflectionKey = ''
    static #lastPrecision = NaN
    static #lastPrecisionKey = ''

    /**
     * Builds the cache key for one ordered owner tolerance measurement.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {{linearDeflection?: number, useLinearEndpointPcurveBsplineGap?: boolean, computedPointProjectionCache?: Map<string, number[]>}} options Shape-level meshing estimates.
     * @param {string|null} surfaceCacheKey Optional stable owner-surface cache key.
     * @returns {string|null} Cache key, or `null` when the owner is not cacheable.
     * @internal
     */
    static resolveToleranceCacheKey(edge, surface, options, surfaceCacheKey) {
        if (!Number.isFinite(edge?.id) || !surface) {
            return null
        }

        const linearDeflection = Number(options?.linearDeflection)
        if (linearDeflection !== GeometryBoundsCacheKeys.#lastDeflection) {
            GeometryBoundsCacheKeys.#lastDeflection = linearDeflection
            GeometryBoundsCacheKeys.#lastDeflectionKey = Number.isFinite(linearDeflection) ? linearDeflection.toPrecision(17) : 'none'
        }
        const modelPrecision = Number(options?.modelPrecision)
        if (modelPrecision !== GeometryBoundsCacheKeys.#lastPrecision) {
            GeometryBoundsCacheKeys.#lastPrecision = modelPrecision
            GeometryBoundsCacheKeys.#lastPrecisionKey = Number.isFinite(modelPrecision) ? modelPrecision.toPrecision(17) : 'none'
        }
        const deflectionKey = GeometryBoundsCacheKeys.#lastDeflectionKey
        const precisionKey = GeometryBoundsCacheKeys.#lastPrecisionKey
        const resolvedSurfaceKey = surfaceCacheKey ?? GeometryBoundsCacheKeys.resolveSurfaceDescriptorCacheKey(surface)
        return resolvedSurfaceKey
            ? `edge:${edge.id}|pcurve:${GeometryBoundsCacheKeys.#resolvePcurveCacheKey(edge)}|deflection:${deflectionKey}|precision:${precisionKey}|surface:${resolvedSurfaceKey}|owner:${options?.owningFace?.id ?? 'none'}`
            : null
    }

    /**
     * Builds a cache key for one deflection-independent direct projection scan.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {number} firstParameter Exact trimmed start parameter.
     * @param {number} lastParameter Exact trimmed end parameter.
     * @param {string|null} surfaceCacheKey Optional stable owner-surface cache key.
     * @returns {string|null} Stable exact measurement key, or null when uncacheable.
     * @internal
     */
    static resolveProjectedGapCacheKey(edge, surface, firstParameter, lastParameter, surfaceCacheKey) {
        if (!Number.isFinite(edge?.id) || !Number.isFinite(firstParameter) || !Number.isFinite(lastParameter) || !surface) {
            return null
        }

        const resolvedSurfaceKey = surfaceCacheKey ?? GeometryBoundsCacheKeys.resolveSurfaceDescriptorCacheKey(surface)
        if (!resolvedSurfaceKey) {
            return null
        }
        return `edge:${edge.id}|pcurve:${GeometryBoundsCacheKeys.#resolvePcurveCacheKey(edge)}|range:${GeometryBoundsCacheKeys.#exactNumberCacheKey(firstParameter)}:${GeometryBoundsCacheKeys.#exactNumberCacheKey(lastParameter)}|surface:${resolvedSurfaceKey}`
    }

    /**
     * Builds a stable structural key for an analytic or B-spline surface descriptor.
     *
     * @param {object} surface Surface descriptor.
     * @returns {string|null} Stable descriptor key.
     * @internal
     */
    static resolveSurfaceDescriptorCacheKey(surface) {
        if (!surface?.type) {
            return null
        }

        switch (surface.type) {
            case 'plane':
                return `plane|${GeometryBoundsCacheKeys.#pointKey(surface.origin)}|${GeometryBoundsCacheKeys.#pointKey(surface.xAxis)}|${GeometryBoundsCacheKeys.#pointKey(surface.yAxis)}|${GeometryBoundsCacheKeys.#pointKey(surface.zAxis)}`
            case 'cylinder':
                return [
                    'cylinder',
                    GeometryBoundsCacheKeys.#pointKey(surface.origin),
                    GeometryBoundsCacheKeys.#pointKey(surface.xAxis),
                    GeometryBoundsCacheKeys.#pointKey(surface.yAxis),
                    GeometryBoundsCacheKeys.#pointKey(surface.zAxis),
                    GeometryBoundsCacheKeys.#numberKey(surface.radius)
                ].join('|')
            case 'cone':
                return [
                    'cone',
                    GeometryBoundsCacheKeys.#pointKey(surface.origin),
                    GeometryBoundsCacheKeys.#pointKey(surface.xAxis),
                    GeometryBoundsCacheKeys.#pointKey(surface.yAxis),
                    GeometryBoundsCacheKeys.#pointKey(surface.zAxis),
                    GeometryBoundsCacheKeys.#numberKey(surface.radius),
                    GeometryBoundsCacheKeys.#numberKey(surface.semiAngle)
                ].join('|')
            case 'sphere':
                return [
                    'sphere',
                    GeometryBoundsCacheKeys.#pointKey(surface.origin),
                    GeometryBoundsCacheKeys.#pointKey(surface.xAxis),
                    GeometryBoundsCacheKeys.#pointKey(surface.yAxis),
                    GeometryBoundsCacheKeys.#pointKey(surface.zAxis),
                    GeometryBoundsCacheKeys.#numberKey(surface.radius)
                ].join('|')
            case 'torus':
                return [
                    'torus',
                    GeometryBoundsCacheKeys.#pointKey(surface.origin),
                    GeometryBoundsCacheKeys.#pointKey(surface.xAxis),
                    GeometryBoundsCacheKeys.#pointKey(surface.yAxis),
                    GeometryBoundsCacheKeys.#pointKey(surface.zAxis),
                    GeometryBoundsCacheKeys.#numberKey(surface.majorRadius),
                    GeometryBoundsCacheKeys.#numberKey(surface.minorRadius)
                ].join('|')
            default:
                return JSON.stringify(surface)
        }
    }

    /**
     * Formats one finite number as a stable exact cache-key component.
     *
     * @param {number} value Finite numeric value.
     * @returns {string} Round-trip-safe numeric key preserving signed zero.
     * @private
     */
    static #exactNumberCacheKey(value) {
        return Object.is(value, -0) ? '-0' : value.toPrecision(17)
    }

    /**
     * Resolves the face-local pcurve identity for an owner tolerance cache key.
     *
     * @param {object} edge Topological edge descriptor.
     * @returns {string} Stable pcurve key.
     * @private
     */
    static #resolvePcurveCacheKey(edge) {
        if (Number.isFinite(edge?.pcurve?.id)) {
            return `entity:${edge.pcurve.id}`
        }
        if (Number.isFinite(edge?.pcurve?.curve?.id)) {
            return `curve:${edge.pcurve.curve.id}`
        }
        return 'none'
    }

    /**
     * Builds a stable numeric tuple key.
     *
     * @param {number[]} point Numeric tuple.
     * @returns {string} Stable tuple key.
     * @private
     */
    static #pointKey(point) {
        return Array.isArray(point) ? point.map((value) => GeometryBoundsCacheKeys.#numberKey(value)).join(',') : ''
    }

    /**
     * Builds a stable numeric key.
     *
     * @param {number} value Numeric value.
     * @returns {string} Stable numeric key.
     * @private
     */
    static #numberKey(value) {
        const numberValue = Number(value)
        return Number.isFinite(numberValue) ? numberValue.toPrecision(17) : 'nan'
    }
}
