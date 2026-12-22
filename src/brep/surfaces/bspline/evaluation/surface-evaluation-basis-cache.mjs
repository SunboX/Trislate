import { BsplineBasis } from './basis-evaluation.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { FixedBsplineParameterCache } from './fixed-bspline-parameter-cache.mjs'

/** Resolves fixed and cached spline basis values for surface evaluation. */
export class BsplineSurfaceBasisCache {
    static #bsplineSurfaceBasisCaches = new WeakMap()
    static #MAX_SURFACE_BASIS_CACHE_ENTRIES = 4096

    /**
     * Resolves the final evaluable knot span from an expanded surface knot sequence.
     *
     * Periodic knot sequences contain wrapped knots beyond the principal domain, so the last control
     * point index is not also the last span index. The flat-knot bounds used by curve span cache parameters
     * define the span range for both periodic and non-periodic surfaces.
     *
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} degree B-spline degree.
     * @returns {number} Last evaluable span index.
     * @internal
     */
    static resolveLastSpan(knotVector, degree) {
        return knotVector.length - degree - 2
    }

    /**
     * Resolves an active pole index, wrapping it for periodic surface axes.
     *
     * @param {number} index Unwrapped active-pole index.
     * @param {number} controlPointCount Pole count on the axis.
     * @param {boolean} periodic Whether the axis is periodic.
     * @returns {number} Control-point array index.
     * @internal
     */
    static resolveControlIndex(index, controlPointCount, periodic) {
        if (!periodic || controlPointCount <= 0) {
            return index
        }
        return ((index % controlPointCount) + controlPointCount) % controlPointCount
    }

    /**
     * Resolves parameters passed to one ordered B-spline surface evaluation.
     *
     * The periodic surface parameter wrapping maps values outside a periodic axis back
     * into its principal flat-knot range before locating a span. This remains necessary when callers
     * deliberately retain an unwrapped continuation parameter: a small negative seam ordinate is
     * evaluated from the upper span, not extrapolated from the lower span.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Requested surface parameters.
     * @param {boolean} clampUv Whether non-periodic parameters should be clamped to their domain.
     * @returns {number[]} Parameters used for surface evaluation.
     * @internal
     */
    static resolveEvaluationUv(surface, uv, clampUv) {
        return [
            BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.uPeriodic, surface.uDomain, uv[0], clampUv),
            BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.vPeriodic, surface.vDomain, uv[1], clampUv)
        ]
    }

    /**
     * Resolves one axis of {@link BsplineSurfaceBasisCache.resolveEvaluationUv} without building a UV pair.
     * @param {boolean|undefined} periodic Whether the axis uses periodic normalization.
     * @param {number[]} domain Principal axis domain.
     * @param {number} parameter Requested axis parameter.
     * @param {boolean} clampUv Whether a non-periodic parameter is clamped to its domain.
     * @returns {number} Parameter used for surface evaluation on this axis.
     * @internal
     */
    static resolveEvaluationParameter(periodic, domain, parameter, clampUv) {
        return periodic
            ? BsplineSurfaceBasisCache.normalizePeriodicParameter(parameter, domain)
            : clampUv
              ? GeometryMath.clampToRange(parameter, domain)
              : parameter
    }

    /**
     * Applies the inclusive periodic parameter normalization for one surface axis.
     *
     * @param {number} parameter Requested axis parameter.
     * @param {number[]} domain Principal periodic domain.
     * @returns {number} Equivalent parameter inside the inclusive principal domain.
     * @internal
     */
    static normalizePeriodicParameter(parameter, domain) {
        const first = domain?.[0]
        const last = domain?.[1]
        const period = last - first
        if (!Number.isFinite(parameter) || !Number.isFinite(period) || period <= Number.EPSILON * Math.abs(parameter)) {
            return parameter
        }

        if (parameter < first) {
            return parameter + period * (Math.trunc((first - parameter) / period) + 1)
        }
        if (parameter > last) {
            return parameter - period * (Math.trunc((parameter - last) / period) + 1)
        }
        return parameter
    }

    /**
     * Resolves cached point evaluation basis values for one surface axis and parameter.
     *
     * @param {object} surface B-spline surface descriptor that owns the cache.
     * @param {'u'|'v'} axis Surface parameter axis.
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} degree B-spline degree.
     * @param {object|null} [surfaceContext=null] Optional operation-scoped surface cache.
     * @param {FixedBsplineParameterCache|null} [preparedCache=null] Optional already resolved exact-parameter cache.
     * @returns {number[]} Read-only cached basis values.
     * @internal
     */
    static resolveCachedBsplineBasisFunctions(
        surface,
        axis,
        knotVector,
        span,
        parameter,
        degree,
        surfaceContext = null,
        preparedCache = null
    ) {
        const cache = preparedCache ?? surfaceContext?.resolveBasisCache(axis) ?? BsplineSurfaceBasisCache.resolveSurfaceBasisCache(surface, axis, 'basis')
        const cachedBasis = cache.get(span, parameter)
        if (cachedBasis !== undefined) {
            return cachedBasis
        }

        const evaluationWorkspace = degree > 3 ? surfaceContext?.resolveBasisEvaluationWorkspace(axis) : null
        const basis = evaluationWorkspace
            ? BsplineBasis.evaluateBasisFunctionsWithWorkspace(knotVector, span, parameter, degree, evaluationWorkspace)
            : BsplineBasis.evaluateBasisFunctions(knotVector, span, parameter, degree)
        cache.set(span, parameter, basis)
        return basis
    }

    /**
     * Resolves cached basis derivatives for one surface axis and parameter.
     *
     * @param {object} surface B-spline surface descriptor that owns the cache.
     * @param {'u'|'v'} axis Surface parameter axis.
     * @param {number[]} knotVector Expanded knot vector.
     * @param {number} span Knot span index.
     * @param {number} parameter Parameter value.
     * @param {number} degree B-spline degree.
     * @param {number} derivativeOrder Highest derivative order.
     * @param {object|null} [surfaceContext=null] Optional operation-scoped surface cache.
     * @returns {number[][]} Read-only cached basis derivative values by order.
     * @internal
     */
    static resolveCachedBsplineBasisFunctionDerivatives(
        surface,
        axis,
        knotVector,
        span,
        parameter,
        degree,
        derivativeOrder,
        surfaceContext = null
    ) {
        const cache =
            surfaceContext?.resolveDerivativeCache(axis, derivativeOrder) ??
            BsplineSurfaceBasisCache.resolveSurfaceBasisCache(surface, axis, 'derivatives', derivativeOrder)
        const cachedDerivatives = cache.get(span, parameter)
        if (cachedDerivatives !== undefined) {
            return cachedDerivatives
        }

        const evaluationWorkspace = degree > 3 ? surfaceContext?.resolveBasisEvaluationWorkspace(axis) : null
        const derivatives = evaluationWorkspace
            ? BsplineBasis.evaluateBasisFunctionDerivativesWithWorkspace(knotVector, span, parameter, degree, derivativeOrder, evaluationWorkspace)
            : BsplineBasis.evaluateBasisFunctionDerivatives(knotVector, span, parameter, degree, derivativeOrder)
        cache.set(span, parameter, derivatives)
        return derivatives
    }

    /**
     * Resolves one basis cache map for a surface, axis, and basis kind.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {'u'|'v'} axis Surface parameter axis.
     * @param {'basis'|'derivatives'} kind Cached basis data kind.
     * @param {number} [derivativeOrder=0] Highest derivative order for derivative caches.
     * @returns {FixedBsplineParameterCache} Mutable exact-parameter cache.
     * @internal
     */
    static resolveSurfaceBasisCache(surface, axis, kind, derivativeOrder = 0) {
        let surfaceCaches = BsplineSurfaceBasisCache.#bsplineSurfaceBasisCaches.get(surface)
        if (!surfaceCaches) {
            surfaceCaches = BsplineSurfaceBasisCache.#createSurfaceBasisCaches()
            BsplineSurfaceBasisCache.#bsplineSurfaceBasisCaches.set(surface, surfaceCaches)
        }

        if (kind === 'basis') {
            return surfaceCaches[axis].basis
        }

        let derivativeCache = surfaceCaches[axis].derivatives.get(derivativeOrder)
        if (!derivativeCache) {
            derivativeCache = new FixedBsplineParameterCache(BsplineSurfaceBasisCache.#MAX_SURFACE_BASIS_CACHE_ENTRIES)
            surfaceCaches[axis].derivatives.set(derivativeOrder, derivativeCache)
        }
        return derivativeCache
    }

    /**
     * Creates independent bounded basis and derivative caches for both surface axes.
     *
     * Each surface fixes the degree on both axes, so only derivative order requires a separate map.
     *
     * @returns {{u: {basis: FixedBsplineParameterCache, derivatives: Map<number, FixedBsplineParameterCache>}, v: {basis: FixedBsplineParameterCache, derivatives: Map<number, FixedBsplineParameterCache>}}} Surface basis cache record.
     * @private
     */
    static #createSurfaceBasisCaches() {
        return {
            u: {
                basis: new FixedBsplineParameterCache(BsplineSurfaceBasisCache.#MAX_SURFACE_BASIS_CACHE_ENTRIES),
                derivatives: new Map()
            },
            v: {
                basis: new FixedBsplineParameterCache(BsplineSurfaceBasisCache.#MAX_SURFACE_BASIS_CACHE_ENTRIES),
                derivatives: new Map()
            }
        }
    }
}
