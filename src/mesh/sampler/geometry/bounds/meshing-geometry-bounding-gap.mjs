import { TransferredEdgeRange } from '../../../../brep/transfer/edge-ranges.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/wire-domain.mjs'
import { resolveTransferredLineDirection, StepMeshingScope } from '../../../../brep/transfer/step-meshing-scope.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { BsplineSurfaceProjection } from '../../../../brep/surfaces/bspline/projection/surface-projection.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../../bands/circular-rail-parameters.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'
import { estimateStoredPcurveEdgeTolerance } from '../../pcurves/stored/boundary.mjs'
import { resolveCachedSurfacePointProjection } from '../uv-point-lookup.mjs'
import { resolveEllipseSeamSplitTolerance } from '../../cylinder/periodic-spline-cuts.mjs'
import { resolveGeneratedAnalyticPcurveTolerance, resolveOwnerPcurveTolerance } from '../../pcurves/analytic-pcurves.mjs'

/**
 * Resolves the trimmed parameter range of one edge on its supporting 3D curve.
 *
 * @param {object} edge Topological edge descriptor.
 * @param {object} curve Curve descriptor.
 * @param {{lengthUnitScale?: number}} [settings={}] Working-unit projection settings.
 * @returns {number[]} Increasing retained `[firstParameter, lastParameter]`.
 * @private
 */
export function resolveTrimmedCurveParameterRange(edge, curve, settings = {}) {
    const transferredRange = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
    if (transferredRange) {
        return transferredRange
    }
    if (curve?.type === 'bspline_curve') {
        // Boundary construction validates the interval retained by STEP edge transfer. Reprojecting
        // its vertices with the generic closest-point solver changes the stored
        // pcurve endpoints and the tolerance later used for the 3D bounding box.
        const domain = CurveGeometry.domain(curve)
        return transferParametricEdge(
            { ...edge, start: edge?.start ?? CurveGeometry.evaluatePoint(curve, domain[0]), end: edge?.end ?? CurveGeometry.evaluatePoint(curve, domain[1]) },
            settings,
            curve
        ).range
    }
    if (curve?.type === 'line') {
        // 3D line is unbounded and its transferred unit direction is unit length. Its edge range is
        // the physical projection onto that line, including negative or distant parameters.
        // The generic [0, 1] sampling fallback is not a supporting-line domain.
        const direction = resolveTransferredLineDirection(curve, Number(settings.lengthUnitScale) || 1)
        if (!direction || !Array.isArray(curve.origin) || !Array.isArray(edge?.start) || !Array.isArray(edge?.end)) {
            return [NaN, NaN]
        }
        const first = projectOntoLine(edge.start, curve.origin, direction)
        const last = projectOntoLine(edge.end, curve.origin, direction)
        return [Math.min(first, last), Math.max(first, last)]
    }
    if (curve?.type === 'circle' || curve?.type === 'ellipse') {
        // STEP first orients the endpoint pair in the basis curve direction, then
        // 3D edge parameter adjustment/periodic interval adjustment retains that increasing interval. Sorting endpoint
        // angles instead measures the complementary arc, which may not lie on this face.
        const periodicRange = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        if (periodicRange) {
            return periodicRange
        }
    }
    const domain = CurveGeometry.domain(curve)
    const startParameter = CurveGeometry.findClosestParameter(curve, edge?.start ?? CurveGeometry.evaluatePoint(curve, domain[0]))
    const endParameter = CurveGeometry.findClosestParameter(curve, edge?.end ?? CurveGeometry.evaluatePoint(curve, domain[1]))

    if (!Number.isFinite(startParameter) || !Number.isFinite(endParameter)) {
        return domain.slice()
    }

    const lowerParameter = Math.min(startParameter, endParameter)
    const upperParameter = Math.max(startParameter, endParameter)
    return [Math.max(lowerParameter, domain[0]), Math.min(upperParameter, domain[1])]
}

/**
 * Projects a point onto a transferred line: the dot product of `point - origin` with the unit
 * direction, accumulated from a zero sum in point order. Missing point slots are skipped exactly
 * as an `Array.prototype.reduce` traversal skips them.
 * @param {number[]} point Edge vertex in source coordinates.
 * @param {number[]} origin Line origin in the same coordinates.
 * @param {number[]} direction Transferred unit direction of the line.
 * @returns {number} Signed physical line parameter of the point.
 */
function projectOntoLine(point, origin, direction) {
    let sum = 0
    for (let axis = 0; axis < point.length; axis += 1) {
        if (axis in point) {
            sum = sum + (point[axis] - origin[axis]) * direction[axis]
        }
    }
    return sum
}

/**
 * Retains physical line parameters while measuring the source-space curve geometry.
 *
 * @param {object|null} curve Source curve descriptor.
 * @param {object} settings Unit settings.
 * @returns {object|null} Curve with the same normalized line direction used by STEP transfer.
 * @private
 */
export function resolveToleranceCurveDescriptor(curve, settings) {
    if (curve?.type !== 'line') {
        return curve
    }
    const direction = resolveTransferredLineDirection(curve, Number(settings.lengthUnitScale) || 1)
    return direction ? { ...curve, direction } : curve
}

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

/** Estimates the meshing box gap using transferred shapes and curve support. */
export class MeshingBoundingGap {
    static #SHARED_PARAMETER_CONTROL_SEGMENTS = 22
    static #DEFAULT_PROJECTION_PRECISION = 1e-3

    /**
     * Estimates how far the planar edge tolerance expands the 3D bounding box.
     *
     * For a planar B-spline trim, the parameter curve is the projection of the spatial
     * spline onto the plane. Compare the spatial spline with the lifted projection over
     * the same 22 intervals used to align their parameters.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Plane surface descriptor.
     * @returns {number} Estimated expansion in working length units.
     */
    static resolvePlanarBsplineEdgeBoundingGap(edge, surface) {
        if (surface?.type !== 'plane') {
            return 0
        }

        return MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, surface)
    }

    /**
     * Approximates the same-parameter edge tolerance contributed by one owner surface.
     *
     * The mesher samples the 3D curve and its generated curve-on-surface representation at 22 control
     * segments while healing same-parameter edges. Measuring the distance between the retained 3D curve
     * and the supported surface projection computes the edge tolerance that planar face boxes later
     * use through the shared topological edge.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {{linearDeflection?: number, useLinearEndpointPcurveBsplineGap?: boolean, projectionGapCache?: Map<string, number>, computedPointProjectionCache?: Map<string, number[]>}} [options={}] Shape-level meshing estimates.
     * @param {string|null} [surfaceCacheKey=null] Optional stable owner-surface cache key.
     * @returns {number} Estimated same-parameter tolerance for this owner.
     */
    static resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, surface, options = {}, surfaceCacheKey = null) {
        if (!surface) {
            return 0
        }

        const curve = resolveToleranceCurveDescriptor(AnalyticGeometry.describeCurve(edge?.curve ?? null), options)
        if (!MeshingBoundingGap.#shouldMeasureGeneratedCurveOnSurfaceTolerance(edge, curve, surface)) {
            return 0
        }

        const [firstParameter, lastParameter] = resolveTrimmedCurveParameterRange(edge, curve, options)
        if (!Number.isFinite(firstParameter) || !Number.isFinite(lastParameter)) {
            return 0
        }

        const projectedGapCache = options?.projectionGapCache
        const resolvedSurfaceCacheKey =
            surfaceCacheKey ??
            (projectedGapCache instanceof Map || options?.computedPointProjectionCache instanceof Map
                ? GeometryBoundsCacheKeys.resolveSurfaceDescriptorCacheKey(surface)
                : null)
        const projectedGapCacheKey =
            projectedGapCache instanceof Map
                ? GeometryBoundsCacheKeys.resolveProjectedGapCacheKey(edge, surface, firstParameter, lastParameter, resolvedSurfaceCacheKey)
                : null
        if (surface.type === 'bspline_surface') {
            return withBsplineSurfaceEvaluationContext(surface, () =>
                MeshingBoundingGap.#resolveCurveOnSurfaceBsplineEdgeBoundingGapWithContext(
                    curve,
                    surface,
                    firstParameter,
                    lastParameter,
                    options,
                    projectedGapCache,
                    projectedGapCacheKey,
                    resolvedSurfaceCacheKey
                )
            )
        }
        return MeshingBoundingGap.#resolveCurveOnSurfaceBsplineEdgeBoundingGapWithContext(
            curve,
            surface,
            firstParameter,
            lastParameter,
            options,
            projectedGapCache,
            projectedGapCacheKey,
            resolvedSurfaceCacheKey
        )
    }

    /**
     * Resolves the ordered healed topological edge tolerance for one owner surface.
     *
     * Imported STEP pcurves and generated projection pcurves can expose the same pointwise
     * deviation through different parameter ranges. The importer repairs the edge before storing its tolerance,
     * so choose the smaller admissible envelope when both measurements are available.
     * When only one measurement exists, keep that owner's contribution.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {{linearDeflection?: number, useLinearEndpointPcurveBsplineGap?: boolean}} [options={}] Shape-level meshing estimates.
     * @param {string|null} [surfaceCacheKey=null] Optional stable owner-surface cache key.
     * @returns {number} Estimated edge tolerance for this owner.
     */
    static resolveCurveOnSurfaceEdgeTolerance(edge, surface, options = {}, surfaceCacheKey = null) {
        return MeshingBoundingGap.resolveCurveOnSurfaceTolerances(edge, surface, options, surfaceCacheKey).edgeTolerance
    }

    /**
     * Resolves the ordered edge and face-shape tolerance contributions for one owner surface.
     *
     * The edge and shape queries are derived from the same stored-pcurve and projected-pcurve
     * deviations. Resolving both from a single measurement keeps the replay equivalent while avoiding
     * multiple expensive B-spline projection scans for every shared edge owner.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {{
     *     linearDeflection?: number,
     *     useLinearEndpointPcurveBsplineGap?: boolean,
     *     toleranceCache?: Map<string, {edgeTolerance: number, shapeTolerance: number}>,
     *     projectionGapCache?: Map<string, number>,
     *     owningFace?: object,
     *     modelPrecision?: number
     * }} [options={}]
     * Shape-level meshing estimates and the face whose healing owns the pcurve.
     * @param {string|null} [surfaceCacheKey=null] Optional stable owner-surface cache key.
     * @returns {{edgeTolerance: number, shapeTolerance: number}} Estimated owner tolerance contributions.
     */
    static resolveCurveOnSurfaceTolerances(edge, surface, options = {}, surfaceCacheKey = null) {
        const cache = options?.toleranceCache
        const cacheKey = cache instanceof Map ? GeometryBoundsCacheKeys.resolveToleranceCacheKey(edge, surface, options, surfaceCacheKey) : null
        if (cacheKey && cache.has(cacheKey)) {
            return cache.get(cacheKey)
        }

        const retainedTolerance = resolveOwnerPcurveTolerance(edge, surface, options)
        if (retainedTolerance !== null) {
            const tolerances = { edgeTolerance: retainedTolerance, shapeTolerance: retainedTolerance }
            if (cacheKey) {
                cache.set(cacheKey, tolerances)
            }
            return tolerances
        }

        const splitTolerance = resolveEllipseSeamSplitTolerance(edge, surface, options)
        if (splitTolerance > 0) {
            const tolerances = {
                edgeTolerance: splitTolerance,
                shapeTolerance: splitTolerance
            }
            if (cacheKey) {
                cache.set(cacheKey, tolerances)
            }
            return tolerances
        }

        const storedTolerance = estimateStoredPcurveEdgeTolerance(edge, surface, options)
        const curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        // A 3D B-spline receives a generated pcurve when STEP did not store one. The mesher retains that
        // owner's measured projection tolerance on the shared topological edge, so a later planar
        // owner sees the same tolerance when its shape box is enlarged.
        const hasGeneratedPcurve = curve?.type === 'bspline_curve'
        const projectedTolerance =
            resolveGeneratedAnalyticPcurveTolerance(edge, surface, options) ??
            (edge?.pcurve || surface?.type === 'bspline_surface' || hasGeneratedPcurve
                ? MeshingBoundingGap.resolveCurveOnSurfaceBsplineEdgeBoundingGap(edge, surface, options, surfaceCacheKey)
                : 0)
        const modelPrecision = Number(options?.modelPrecision)
        const projectionThreshold = Number.isFinite(modelPrecision) && modelPrecision > 0 ? Math.min(1, 2 * modelPrecision) : Infinity
        const edgeTolerance = MeshingBoundingGap.#resolveEdgeTolerance(storedTolerance, storedTolerance, projectedTolerance, projectionThreshold)

        const tolerances = {
            edgeTolerance,
            shapeTolerance: edgeTolerance
        }
        if (cacheKey) {
            cache.set(cacheKey, tolerances)
        }
        return tolerances
    }

    /**
     * Reports whether transfer builds and validates a generated pcurve for this owner.
     *
     * The projector maps every supported 3D B-spline trim that arrives without a pcurve. Analytic owners
     * use analytic surface parameter recovery for the 23-point projection walk, while free-form surfaces use their
     * iterative projector; both paths retain the measured 3D-to-surface deviation as edge tolerance.
     *
     * @param {object} edge Topological edge descriptor.
     * @param {object|null} curve Resolved 3D curve descriptor.
     * @param {object} surface Owner surface descriptor.
     * @returns {boolean} Whether generated/stored pcurve deviation contributes to edge tolerance.
     * @private
     */
    static #shouldMeasureGeneratedCurveOnSurfaceTolerance(edge, curve, surface) {
        if (!curve) {
            return false
        }

        return curve.type === 'bspline_curve' || surface.type === 'bspline_surface'
    }

    /**
     * Measures one validated 3D curve against its owner surface.
     *
     * @param {object} curve Supported curve descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {number} firstParameter Trimmed first parameter.
     * @param {number} lastParameter Trimmed last parameter.
     * @param {{linearDeflection?: number, useLinearEndpointPcurveBsplineGap?: boolean, computedPointProjectionCache?: Map<string, number[]>}} options Shape-level meshing estimates.
     * @param {Map<string, number>|undefined} projectedGapCache Caller-owned raw projected-gap cache.
     * @param {string|null} projectedGapCacheKey Stable exact measurement key.
     * @param {string|null} surfaceCacheKey Stable owner-surface identity.
     * @returns {number} Estimated same-parameter tolerance for this owner.
     * @private
     */
    static #resolveCurveOnSurfaceBsplineEdgeBoundingGapWithContext(
        curve,
        surface,
        firstParameter,
        lastParameter,
        options,
        projectedGapCache,
        projectedGapCacheKey,
        surfaceCacheKey
    ) {
        const projectedGap = MeshingBoundingGap.#resolveCachedProjectedBsplineEdgeBoundingGap(
            curve,
            surface,
            firstParameter,
            lastParameter,
            projectedGapCache,
            projectedGapCacheKey,
            options?.computedPointProjectionCache,
            surfaceCacheKey,
            options
        )
        const projectedTolerance = projectedGap * (1 + 1e-5)
        const endpointTolerance =
            curve.type !== 'bspline_curve' || options?.useLinearEndpointPcurveBsplineGap === false
                ? 0
                : MeshingBoundingGap.#resolveLinearEndpointPcurveBsplineEdgeBoundingGap(curve, surface, firstParameter, lastParameter, options, surfaceCacheKey)

        return Math.max(projectedTolerance, endpointTolerance)
    }

    /**
     * Resolves the ordered healed topological edge tolerance from measured deviations.
     *
     * @param {number} storedTolerance Stored pcurve deviation estimate.
     * @param {number} storedCheckTolerance Stored pcurve tolerance after same-range healing.
     * @param {number} projectedTolerance Projected curve-on-surface deviation estimate.
     * @param {number} projectionThreshold `min(1, 2 * default read precision)` acceptance threshold.
     * @returns {number} Estimated edge tolerance.
     * @private
     */
    static #resolveEdgeTolerance(storedTolerance, storedCheckTolerance, projectedTolerance, projectionThreshold) {
        // pcurve validation retains the transferred pcurve unless its
        // matching-domain-healed tolerance crosses this import-precision threshold. Only then does the solver
        // rebuild the pcurve by projection and accept the replacement when it lowers the tolerance.
        if (storedTolerance > 0 && storedCheckTolerance > projectionThreshold && projectedTolerance > 0) {
            return Math.min(storedTolerance, projectedTolerance)
        }

        return storedTolerance > 0 ? storedTolerance : projectedTolerance
    }

    /**
     * Resolves one raw direct projection gap through a caller-owned exact cache.
     *
     * @param {object} curve Supported curve descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {number} firstParameter Trimmed first parameter.
     * @param {number} lastParameter Trimmed last parameter.
     * @param {Map<string, number>|undefined} cache Caller-owned raw projected-gap cache.
     * @param {string|null} cacheKey Stable exact measurement key.
     * @param {Map<string, number[]>|undefined} pointProjectionCache Caller-owned exact point-projection cache.
     * @param {string|null} surfaceCacheKey Stable owner-surface identity.
     * @param {{modelPrecision?: number, workingLengthScale?: number}} options Projection validation options.
     * @returns {number} Unscaled maximum direct projection gap.
     * @private
     */
    static #resolveCachedProjectedBsplineEdgeBoundingGap(
        curve,
        surface,
        firstParameter,
        lastParameter,
        cache,
        cacheKey,
        pointProjectionCache,
        surfaceCacheKey,
        options
    ) {
        if (cacheKey !== null && cache?.has(cacheKey)) {
            return cache.get(cacheKey)
        }

        const projectedGap = MeshingBoundingGap.#resolveProjectedBsplineEdgeBoundingGap(
            curve,
            surface,
            firstParameter,
            lastParameter,
            pointProjectionCache,
            surfaceCacheKey,
            options
        )
        if (cacheKey !== null) {
            cache?.set(cacheKey, projectedGap)
        }
        return projectedGap
    }

    /**
     * Measures a B-spline edge against direct nearest projection on the owner surface.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {number} firstParameter Trimmed first parameter.
     * @param {number} lastParameter Trimmed last parameter.
     * @param {Map<string, number[]>|undefined} pointProjectionCache Caller-owned exact point-projection cache.
     * @param {string|null} surfaceCacheKey Stable owner-surface identity.
     * @param {{modelPrecision?: number, repairPrecision?: number, workingLengthScale?: number}} options Projection validation options.
     * @returns {number} Maximum 3D deviation from nearest surface projection.
     * @private
     */
    static #resolveProjectedBsplineEdgeBoundingGap(
        curve,
        surface,
        firstParameter,
        lastParameter,
        pointProjectionCache,
        surfaceCacheKey,
        options
    ) {
        let maximumDeviation = 0
        // The entire trimmed interval already has a gap cache. On a private cone or cylinder,
        // Analytic surface evaluation's analytic inverse costs less than an exact point key. Keep the two endpoint
        // projections for the chord test and preserve standalone callers' point caches.
        const directInterior =
            (surface.type === 'cone' || surface.type === 'cylinder') &&
            StepMeshingScope.hasPrivateStepGeometryInput(surface) &&
            StepMeshingScope.hasUnobservedMeshingInput()
        let continuationUv = null
        for (let index = 0; index <= MeshingBoundingGap.#SHARED_PARAMETER_CONTROL_SEGMENTS; index += 1) {
            const interpolation = index / MeshingBoundingGap.#SHARED_PARAMETER_CONTROL_SEGMENTS
            const parameter = firstParameter * (1 - interpolation) + lastParameter * interpolation
            const point = CurveGeometry.evaluatePoint(curve, parameter)
            let uv
            if (surface.type === 'bspline_surface' && continuationUv) {
                uv = BsplineSurfaceProjection.projectCurveParameterToSurface(surface, curve, parameter, continuationUv, {
                    continuationOnly: true,
                    curvePoint: point
                })
            } else if (directInterior && index > 0 && index < MeshingBoundingGap.#SHARED_PARAMETER_CONTROL_SEGMENTS) {
                uv = AnalyticGeometry.projectToSurface(surface, point)
            } else {
                uv = resolveCachedSurfacePointProjection(pointProjectionCache, surfaceCacheKey, point, () =>
                    AnalyticGeometry.projectToSurface(surface, point)
                )
            }
            let projectedPoint = AnalyticGeometry.evaluateSurface(surface, uv).position
            if (!MeshingBoundingGap.#isFinitePoint(point, 3) || !MeshingBoundingGap.#isFinitePoint(uv, 2) || !MeshingBoundingGap.#isFinitePoint(projectedPoint, 3)) {
                continuationUv = null
                continue
            }

            let projectedUv = uv
            let deviation = CircularRailSampling.pointDistance(point, projectedPoint)
            if (surface.type === 'bspline_surface' && continuationUv && deviation > MeshingBoundingGap.#resolveOrderedProjectionPrecision(options)) {
                const directUv = resolveCachedSurfacePointProjection(pointProjectionCache, surfaceCacheKey, point, () =>
                    AnalyticGeometry.projectToSurface(surface, point)
                )
                const directPoint = AnalyticGeometry.evaluateSurface(surface, directUv).position
                const directDeviation = CircularRailSampling.pointDistance(point, directPoint)
                if (MeshingBoundingGap.#isFinitePoint(directUv, 2) && MeshingBoundingGap.#isFinitePoint(directPoint, 3) && directDeviation < deviation) {
                    projectedUv = directUv
                    projectedPoint = directPoint
                    deviation = directDeviation
                }
            }

            continuationUv = projectedUv
            maximumDeviation = Math.max(maximumDeviation, deviation)
        }

        return Math.max(maximumDeviation, 0)
    }

    /**
     * Measures the same-parameter tolerance against the linear owner-surface pcurve replay.
     *
     * shape bounding box expansion uses the stored pcurve on analytic owners when deriving the shared edge
     * tolerance that later widens planar face boxes. For compact analytic and B-spline surface trims,
     * The projector stores a straight 2D pcurve between projected edge endpoints; nearest projection hides that
     * deviation. Wider B-spline surface deviations are projected into multi-pole pcurves instead, so
     * the endpoint line is retained only when it passes the surface-normal validation.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {object} surface Owner surface descriptor.
     * @param {number} firstParameter Trimmed first parameter.
     * @param {number} lastParameter Trimmed last parameter.
     * @param {{modelPrecision?: number, repairPrecision?: number, workingLengthScale?: number,
     *     computedPointProjectionCache?: Map<string, number[]>}} [options={}] STEP precision, units and optional point cache.
     * @param {string|null} [surfaceCacheKey=null] Stable owner-surface identity.
     * @returns {number} Maximum 3D deviation from the linear endpoint pcurve.
     * @private
     */
    static #resolveLinearEndpointPcurveBsplineEdgeBoundingGap(
        curve,
        surface,
        firstParameter,
        lastParameter,
        options = {},
        surfaceCacheKey = null
    ) {
        if (surface?.type !== 'cylinder' && surface?.type !== 'cone' && surface?.type !== 'bspline_surface') {
            return 0
        }

        const firstPoint = CurveGeometry.evaluatePoint(curve, firstParameter)
        const lastPoint = CurveGeometry.evaluatePoint(curve, lastParameter)
        const firstUv = resolveCachedSurfacePointProjection(options?.computedPointProjectionCache, surfaceCacheKey, firstPoint, () =>
            AnalyticGeometry.projectToSurface(surface, firstPoint)
        )
        const lastUv = resolveCachedSurfacePointProjection(options?.computedPointProjectionCache, surfaceCacheKey, lastPoint, () =>
            AnalyticGeometry.projectToSurface(surface, lastPoint)
        )
        if (!MeshingBoundingGap.#isFinitePoint(firstPoint, 3) || !MeshingBoundingGap.#isFinitePoint(lastPoint, 3) || !MeshingBoundingGap.#isFinitePoint(firstUv, 2) || !MeshingBoundingGap.#isFinitePoint(lastUv, 2)) {
            return 0
        }

        // periodic parameter adjustment stores endpoint-line trims on the
        // positive continuation branch before edge validation measures them. Keeping that full
        // turn is numerically observable because libm reduces the positive and signed-equivalent
        // angles along different floating-point paths.
        const computedPeriodicOffset = surface.type === 'cylinder' || surface.type === 'cone' ? FULL_TURN : 0
        const firstPcurveU = firstUv[0] + computedPeriodicOffset
        const lastPcurveU = lastUv[0] + computedPeriodicOffset
        const periodicLastU = firstPcurveU + MeshingBoundingGap.#resolveShortestPeriodicDelta(firstPcurveU, lastPcurveU)
        let maximumDeviation = 0
        const precision = MeshingBoundingGap.#resolveOrderedProjectionPrecision(options)
        let supportsNormalLineCheck = MeshingBoundingGap.#supportsProjectedLineNormalCheck(surface)
        const squaredDeviations = []
        for (let index = 0; index <= MeshingBoundingGap.#SHARED_PARAMETER_CONTROL_SEGMENTS; index += 1) {
            const interpolation = index / MeshingBoundingGap.#SHARED_PARAMETER_CONTROL_SEGMENTS
            const parameter = firstParameter * (1 - interpolation) + lastParameter * interpolation
            const point = CurveGeometry.evaluatePoint(curve, parameter)
            const uv = [
                firstPcurveU * (1 - interpolation) + periodicLastU * interpolation,
                firstUv[1] * (1 - interpolation) + lastUv[1] * interpolation
            ]
            const surfaceSample = AnalyticGeometry.evaluateSurface(surface, uv)
            const projectedPoint = surfaceSample.position
            if (!MeshingBoundingGap.#isFinitePoint(point, 3) || !MeshingBoundingGap.#isFinitePoint(projectedPoint, 3)) {
                continue
            }

            const deviation = CircularRailSampling.pointDistance(point, projectedPoint)
            squaredDeviations.push(deviation * deviation)
            maximumDeviation = Math.max(maximumDeviation, deviation)
            if (supportsNormalLineCheck) {
                const normalLength = Math.hypot(...(surfaceSample.normal ?? []))
                if (normalLength <= 1e-15) {
                    supportsNormalLineCheck = false
                    continue
                }
                // Projected line construction rejects a chord on the first
                // tangential miss. A singular normal encountered earlier switches to the
                // distance test, whose reference is the first point of the complete interval.
                if (MeshingBoundingGap.#pointToNormalLineDistance(point, projectedPoint, surfaceSample.normal, normalLength) > precision) {
                    return 0
                }
            }
        }

        const endpointPcurveGap = maximumDeviation * (1 + 1e-5)
        if (!supportsNormalLineCheck && !MeshingBoundingGap.#passesProjectedLineDistanceCheck(squaredDeviations, options)) {
            return 0
        }
        return endpointPcurveGap
    }

    /**
     * Applies the fallback straight-pcurve validation for a non-C1 surface.
     *
     * Without a stable surface normal, line fitting requires every interior sample to have the same
     * squared surface offset as the first endpoint within the transfer precision. This distinguishes a
     * genuine offset curve from an arbitrary endpoint chord before the fit accepts the two-pole pcurve.
     *
     * @param {number[]} squaredDeviations Squared 3D deviations at uniformly spaced curve samples.
     * @param {{modelPrecision?: number, workingLengthScale?: number}} options Projection options.
     * @returns {boolean} `true` when the endpoint pcurve passes the distance consistency check.
     * @private
     */
    static #passesProjectedLineDistanceCheck(squaredDeviations, options) {
        if (!Array.isArray(squaredDeviations) || squaredDeviations.length < 2) {
            return false
        }

        let tolerance = MeshingBoundingGap.#resolveOrderedProjectionPrecision(options)
        if (tolerance * tolerance > 1) {
            tolerance = 1e-7
        }
        const firstSquaredDeviation = squaredDeviations[0]
        const baseToleranceSquared = Math.max(tolerance * tolerance, 1e-14)
        const toleranceSquared = Math.max(baseToleranceSquared, baseToleranceSquared * 2 * firstSquaredDeviation)
        for (let index = 1; index < squaredDeviations.length - 1; index += 1) {
            if (Math.abs(firstSquaredDeviation - squaredDeviations[index]) > toleranceSquared) {
                return false
            }
        }
        return true
    }

    /**
     * Reports whether line fitting validates the endpoint pcurve against surface-normal lines.
     *
     * The projector uses this path only when the surface is continuously differentiable in both parameter
     * directions. Analytic cylinders and cones always satisfy that condition. A B-spline surface does
     * so when every interior knot multiplicity leaves at least first-order continuity.
     *
     * @param {object} surface Surface descriptor.
     * @returns {boolean} `true` when the surface supports the normal-line validation path.
     * @private
     */
    static #supportsProjectedLineNormalCheck(surface) {
        if (surface?.type === 'cylinder' || surface?.type === 'cone') {
            return true
        }
        if (surface?.type !== 'bspline_surface') {
            return false
        }

        return (
            MeshingBoundingGap.#isBsplineAxisContinuouslyDifferentiable(surface.uDegree, surface.uMultiplicities) &&
            MeshingBoundingGap.#isBsplineAxisContinuouslyDifferentiable(surface.vDegree, surface.vMultiplicities)
        )
    }

    /**
     * Reports whether one B-spline parameter direction has global C1 continuity.
     *
     * @param {number} degree B-spline degree.
     * @param {number[]} multiplicities Unique-knot multiplicities including both domain ends.
     * @returns {boolean} `true` when all interior knots preserve first-order continuity.
     * @private
     */
    static #isBsplineAxisContinuouslyDifferentiable(degree, multiplicities) {
        if (!Number.isFinite(degree) || degree < 1 || !Array.isArray(multiplicities) || multiplicities.length < 2) {
            return false
        }

        return multiplicities.slice(1, -1).every((multiplicity) => Number(multiplicity) <= degree - 1)
    }

    /**
     * Measures the distance from a point to the surface-normal line through another point.
     *
     * projected line construction accepts a linear pcurve only when each of its
     * 23 source samples stays within transfer precision of this normal line. This is a tangential
     * distance test, rather than the direct point-to-surface distance later stored as edge tolerance.
     *
     * @param {number[]} point Source curve point.
     * @param {number[]} linePoint Point on the surface-normal line.
     * @param {number[]} lineDirection Surface normal.
     * @param {number} length Nonzero magnitude of that normal from the singularity check.
     * @returns {number} Distance from the point to the line.
     * @private
     */
    static #pointToNormalLineDistance(point, linePoint, lineDirection, length) {
        const dx = point[0] - linePoint[0]
        const dy = point[1] - linePoint[1]
        const dz = point[2] - linePoint[2]
        const nx = lineDirection[0] / length
        const ny = lineDirection[1] / length
        const nz = lineDirection[2] / length
        const projection = dx * nx + dy * ny + dz * nz
        return Math.hypot(dx - projection * nx, dy - projection * ny, dz - projection * nz)
    }

    /**
     * Resolves the STEP transfer precision used by projected-line validation.
     *
     * @param {{modelPrecision?: number, workingLengthScale?: number}} options Projection options.
     * @returns {number} Positive precision in document coordinates.
     * @private
     */
    static #resolveOrderedProjectionPrecision(options) {
        const modelPrecision = Number(options?.repairPrecision ?? options?.modelPrecision)
        if (Number.isFinite(modelPrecision) && modelPrecision > 0) {
            return modelPrecision
        }

        const workingLengthScale = Math.max(Math.abs(Number(options?.workingLengthScale) || 1), 1e-12)
        return MeshingBoundingGap.#DEFAULT_PROJECTION_PRECISION / workingLengthScale
    }

    /**
     * Resolves the shortest periodic U delta between two analytic pcurve endpoints.
     *
     * @param {number} firstU First endpoint U.
     * @param {number} lastU Last endpoint U.
     * @returns {number} Period-adjusted delta.
     * @private
     */
    static #resolveShortestPeriodicDelta(firstU, lastU) {
        let delta = lastU - firstU
        const period = Math.PI * 2
        while (delta > Math.PI) {
            delta -= period
        }
        while (delta < -Math.PI) {
            delta += period
        }
        return delta
    }

    /**
     * Reports whether a point-like numeric array has the requested finite coordinate count.
     *
     * @param {number[]} point Candidate point or parameter tuple.
     * @param {number} size Required coordinate count.
     * @returns {boolean} `true` when every required coordinate is finite.
     * @private
     */
    static #isFinitePoint(point, size) {
        if (!Array.isArray(point) || point.length < size) {
            return false
        }

        for (let index = 0; index < size; index += 1) {
            if (!Number.isFinite(point[index])) {
                return false
            }
        }

        return true
    }
}


const FULL_TURN = Math.PI * 2
