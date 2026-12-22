import { SurfacePointAdaptorContext } from '../adaptors/surface-point-adaptor-context.mjs'
import { StepGeometryScope } from '../../analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../transfer/private-step-meshing-scope.mjs'
import { BsplineEvaluationTrace } from './evaluation-trace-context.mjs'
import { BsplineSurfaceBasisCache } from './surface-evaluation-basis-cache.mjs'
import { BsplineSurfacePolynomial } from './surface-evaluation-polynomials.mjs'
import { resolveBsplineSurfaceEvaluationContext } from './surface-evaluation-context.mjs'
import { LocalSurfaceDerivatives } from './surface-local-derivative-state.mjs'
import { SurfaceCacheDerivativeTrace } from './surface-cache-derivative-trace.mjs'

/** Evaluates cached B-spline points and derivatives on specified polynomial spans. */
export class CachedSurfaceEvaluation {
    static #NO_OPTIONS = Object.freeze({})
    // Synchronous work storage. Each evaluator fills and consumes it before returning,
    // and no callback runs in between; escaping results are always newly allocated.
    static #homogeneousPoint = [0.5, 0.5, 0.5, 0.5]
    // Local span coordinates U and V of the point being evaluated. A grid-supplied coordinate and one
    // computed here would otherwise meet in one variable that also holds undefined, which boxes the
    // computed double; both are stored as raw doubles and read back before anything else is called.
    // The derivative-state evaluator stores its outer and inner local coordinates here for the
    // polynomial evaluators, which read them on entry instead of receiving boxed arguments.
    static #localParameters = new Float64Array(2)
    // Inputs of the next #evaluatePointAtSpans call: normalized U and V, then the grid-supplied local
    // U and V when present. That evaluator is too large to inline, and doubles passed to it as
    // arguments would be boxed; each caller writes them immediately before the call, which reads all
    // four on entry.
    static #spanParameters = new Float64Array(4)
    static #derivativeRows = []
    static #partials = []
    static #spanPoles = []
    static #spanCoefficients = []
    static #minKnots = []
    static #maxKnots = []
    // Packed derivative state copied into owned vectors by evaluateCachedDerivativeState.
    static #packedState = new Float64Array(18)
    // Component count of the point the last packed point evaluation write stands for; read right after that write.
    static #writtenLength = 0

    /**
     * Evaluates a B-spline surface point using the cached polynomial.
     *
     * Evaluate each surface point from a cached patch polynomial. Replacing it with
     * a direct basis-function sum would change rounding. Expand the active span around
     * its center, then evaluate the polynomial there. Rounding in this step affects
     * length estimates and near-cocircular Delaunay predicates downstream.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {{clampUv?: boolean, derivativePoint?: boolean, evaluationContext?: object}} [options] Evaluation options; derivativePoint retains the first and second derivatives point arithmetic.
     * @returns {number[]|null} Evaluated point, or `null` when the surface is not suitable for cache replay.
     */
    static evaluateCachedPoint(surface, uv, options = CachedSurfaceEvaluation.#NO_OPTIONS) {
        if (!surface || !Array.isArray(surface.controlPoints) || surface.controlPoints.length === 0) {
            return null
        }

        const clampUv = options.clampUv !== false
        const u = BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.uPeriodic, surface.uDomain, uv[0], clampUv)
        const v = BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.vPeriodic, surface.vDomain, uv[1], clampUv)
        const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
        // The span search reads U and V from the same storage as #evaluatePointAtSpans; nothing in between writes it.
        const parameters = CachedSurfaceEvaluation.#spanParameters
        parameters[0] = u
        parameters[1] = v
        // The adaptor-owned span pair is read immediately; only a missing adaptor locates both axes here.
        const spans =
            typeof u === 'number' && typeof v === 'number'
                ? surfaceContext?.resolveAdaptorSpansAt(parameters)
                : CachedSurfaceEvaluation.#resolveNonNumericSpans(surface, surfaceContext, u, v)
        const uSpan = spans ? spans[0] : BsplineSurfacePolynomial.locateCacheSpanAt(surface.uKnotVector, surface.uDegree, parameters, 0)
        const vSpan = spans ? spans[1] : BsplineSurfacePolynomial.locateCacheSpanAt(surface.vKnotVector, surface.vDegree, parameters, 1)
        if (uSpan === null || vSpan === null) {
            return null
        }

        return CachedSurfaceEvaluation.#evaluatePointAtSpans(surface, surfaceContext, uSpan, vSpan, options, false, false, null)
    }

    /**
     * Writes the XYZ of {@link CachedSurfaceEvaluation.evaluateCachedPoint} into packed storage.
     * Parameter normalization, adaptor span selection, the retained first-axis row and the
     * rational division are the same statements; only the returned point becomes three stores.
     * @param {object} surface B-spline surface descriptor.
     * @param {ArrayLike<number>} uv Storage holding the U and V parameters at `uvOffset`; read before any write.
     * @param {number} uvOffset Index of the U parameter in `uv`.
     * @param {{clampUv?: boolean, derivativePoint?: boolean, evaluationContext?: object}} options Evaluation options of the owning variant.
     * @param {Float64Array|number[]} out Packed destination; it may be `uv` when the written range does not cover the read one.
     * @param {number} outOffset Index receiving X; Y and Z follow it.
     * @returns {boolean} Whether a point was written; false exactly where the owning variant returns null.
     */
    static evaluateCachedPointInto(surface, uv, uvOffset, options, out, outOffset) {
        if (!surface || !Array.isArray(surface.controlPoints) || surface.controlPoints.length === 0) {
            return false
        }

        const clampUv = options.clampUv !== false
        const u = BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.uPeriodic, surface.uDomain, uv[uvOffset], clampUv)
        const v = BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.vPeriodic, surface.vDomain, uv[uvOffset + 1], clampUv)
        const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
        const parameters = CachedSurfaceEvaluation.#spanParameters
        parameters[0] = u
        parameters[1] = v
        const spans =
            typeof u === 'number' && typeof v === 'number'
                ? surfaceContext?.resolveAdaptorSpansAt(parameters)
                : CachedSurfaceEvaluation.#resolveNonNumericSpans(surface, surfaceContext, u, v)
        const uSpan = spans ? spans[0] : BsplineSurfacePolynomial.locateCacheSpanAt(surface.uKnotVector, surface.uDegree, parameters, 0)
        const vSpan = spans ? spans[1] : BsplineSurfacePolynomial.locateCacheSpanAt(surface.vKnotVector, surface.vDegree, parameters, 1)
        if (uSpan === null || vSpan === null) {
            return false
        }

        const written = CachedSurfaceEvaluation.#evaluatePointAtSpans(
            surface, surfaceContext, uSpan, vSpan, options, false, false, null, out, outOffset
        )
        return written !== null
    }

    /**
     * Runs {@link CachedSurfaceEvaluation.evaluateCachedPointInto} and reports the length of the array that
     * {@link CachedSurfaceEvaluation.evaluateCachedPoint} would return, for callers that validate it.
     * @param {object} surface B-spline surface descriptor.
     * @param {ArrayLike<number>} uv Storage holding the U and V parameters at `uvOffset`; read before any write.
     * @param {number} uvOffset Index of the U parameter in `uv`.
     * @param {{clampUv?: boolean, derivativePoint?: boolean, evaluationContext?: object}} options Evaluation options of the owning variant.
     * @param {Float64Array|number[]} out Packed destination receiving X, Y and Z.
     * @param {number} outOffset Index receiving X.
     * @returns {number} 0 where the owning variant returns null; otherwise its point length: 3, or the
     * span entry's dimension when a homogeneous entry is reached through an unweighted descriptor.
     */
    static writeCachedPoint(surface, uv, uvOffset, options, out, outOffset) {
        if (!CachedSurfaceEvaluation.evaluateCachedPointInto(surface, uv, uvOffset, options, out, outOffset)) {
            return 0
        }
        return CachedSurfaceEvaluation.#writtenLength
    }

    /**
     * Resolves both spans for coordinates that are not numbers, keeping the argument form of the span
     * search. Its finite-number check rejects such a coordinate, while a staged Float64Array copy would
     * hold ToNumber of it; the adaptor validity test converts it in its arithmetic either way.
     * Numeric coordinates, the only ones evaluators produce, use the packed path instead.
     * @param {object} surface B-spline surface descriptor.
     * @param {object|null} surfaceContext Adaptor state for this surface, or null.
     * @param {unknown} u Resolved U coordinate.
     * @param {unknown} v Resolved V coordinate.
     * @returns {(number|null)[]} Adaptor-owned span pair, or a newly located pair without an adaptor.
     */
    static #resolveNonNumericSpans(surface, surfaceContext, u, v) {
        return (
            surfaceContext?.resolveAdaptorSpans(u, v) ?? [
                BsplineSurfacePolynomial.locateCacheSpan(surface.uKnotVector, surface.uDegree, u),
                BsplineSurfacePolynomial.locateCacheSpan(surface.vKnotVector, surface.vDegree, v)
            ]
        )
    }

    /**
     * Evaluates a point using the normalized parameters and spans already located
     * by surface grid evaluation's axis grouping. Scalar inputs avoid rebuilding UV arrays and
     * locating the same knots again for every point of the tensor grid.
     * @param {object} surface Valid B-spline support.
     * @param {number} u Normalized U parameter.
     * @param {number} v Normalized V parameter.
     * @param {number|null} uSpan Prelocated flat U knot interval.
     * @param {number|null} vSpan Prelocated flat V knot interval.
     * @param {{derivativePoint?: boolean, evaluationContext?: object}} [options] point evaluation versus derivative-point arithmetic mode and optional adaptor.
     * @param {number} [gridLocalU] Independent U coordinate computed from the grid's located interval.
     * @param {number} [gridLocalV] Independent V coordinate computed from the grid's located interval.
     * @param {import('./types.mjs').GridColumnPolynomial|null} [gridColumn=null] Private fixed first-axis coordinate from this U-major grid.
     * @returns {number[]|null} Independently owned XYZ result.
     */
    static evaluateCachedPointAtSpans(
        surface, u, v, uSpan, vSpan, options = CachedSurfaceEvaluation.#NO_OPTIONS, gridLocalU, gridLocalV, gridColumn = null
    ) {
        if (uSpan === null || vSpan === null) {
            return null
        }

        const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
        const hasGridLocalU = CachedSurfaceEvaluation.#writeSpanParameters(u, v, gridLocalU, gridLocalV)
        return CachedSurfaceEvaluation.#evaluatePointAtSpans(
            surface, surfaceContext, uSpan, vSpan, options, hasGridLocalU, gridLocalV !== undefined && gridLocalV !== null, gridColumn
        )
    }

    /**
     * Stores the inputs of one grid-located {@link CachedSurfaceEvaluation.#evaluatePointAtSpans} call.
     * An absent (undefined or null) grid coordinate is not stored; the evaluator computes it.
     * @param {number} u Normalized U parameter.
     * @param {number} v Normalized V parameter.
     * @param {number|undefined|null} gridLocalU Grid-computed local U coordinate, or absent.
     * @param {number|undefined|null} gridLocalV Grid-computed local V coordinate, or absent.
     * @returns {boolean} Whether a grid U coordinate was supplied.
     */
    static #writeSpanParameters(u, v, gridLocalU, gridLocalV) {
        const parameters = CachedSurfaceEvaluation.#spanParameters
        parameters[0] = u
        parameters[1] = v
        if (gridLocalV !== undefined && gridLocalV !== null) {
            parameters[3] = gridLocalV
        }
        if (gridLocalU === undefined || gridLocalU === null) {
            return false
        }
        parameters[2] = gridLocalU
        return true
    }

    /**
     * Resolves the B-spline surface patch cache polynomial of one located span pair and retains it in the adaptor context.
     * @param {object} surface Valid B-spline support.
     * @param {object|null} surfaceContext Adaptor context of this exact support, or null.
     * @param {number} uSpan Located flat U knot interval.
     * @param {number} vSpan Located flat V knot interval.
     * @returns {import('./types.mjs').SurfaceSpanPolynomial|null} Shared span entry, or null when the span pair has no polynomial.
     */
    static resolveSpanPolynomial(surface, surfaceContext, uSpan, vSpan) {
        let spanEntry = surfaceContext?.getPolynomialEntry(uSpan, vSpan)
        if (spanEntry === undefined) {
            spanEntry = CachedSurfaceEvaluation.#resolvePrivateSpanPolynomial(surface, uSpan, vSpan)
            if (!spanEntry) {
                return null
            }
            surfaceContext?.setPolynomialEntry(uSpan, vSpan, spanEntry)
        }
        return spanEntry
    }

    /**
     * Writes one cached point evaluation node of a span-grouped grid into packed storage.
     * This is {@link CachedSurfaceEvaluation.evaluateCachedPointAtSpans} for point evaluation arithmetic with the
     * adaptor state already resolved by the grid. Spans and local coordinates are read from the axis states
     * inside this frame, so no parameter crosses a call boundary as a boxed number. The span polynomial,
     * the retained first-axis rows of the span entry and grid column, and the rational division
     * (coordinate division in local surface polynomial evaluation) are the same statements in the same order.
     * @param {object} surface Valid B-spline support.
     * @param {object|null} surfaceContext Adaptor context of this exact support resolved once for the grid, or null.
     * @param {{parameter: number, cacheSpan: number, local: number}} uState U axis state: normalized parameter,
     * cache span and local span coordinate.
     * @param {{parameter: number, cacheSpan: number, local: number}} vState V axis state with the same fields;
     * both cache spans must not be null.
     * @param {import('./types.mjs').GridColumnPolynomial|null} gridColumn Private fixed first-axis coordinate
     * from this U-major grid, or null.
     * @param {Float64Array|number[]} out Packed destination.
     * @param {number} outOffset Index receiving X; Y and Z follow it.
     * @returns {boolean} Whether a point was written; false exactly where the span pair has no polynomial.
     */
    static evaluateCachedGridPointInto(surface, surfaceContext, uState, vState, gridColumn, out, outOffset) {
        const uSpan = uState.cacheSpan
        const vSpan = vState.cacheSpan
        let spanEntry = surfaceContext?.getPolynomialEntry(uSpan, vSpan)
        if (spanEntry === undefined) {
            spanEntry = CachedSurfaceEvaluation.#resolvePrivateSpanPolynomial(surface, uSpan, vSpan)
            if (!spanEntry) {
                return false
            }
            surfaceContext?.setPolynomialEntry(uSpan, vSpan, spanEntry)
        }
        const dimension = spanEntry.dimension
        // Local surface polynomial evaluation reduces the larger degree first; the grid supplies both local coordinates.
        const evaluatesUFirst = spanEntry.maxDegreeAxis === 'u'
        const maxParameter = evaluatesUFirst ? uState.local : vState.local
        const minParameter = evaluatesUFirst ? vState.local : uState.local
        const maxDegree = evaluatesUFirst ? spanEntry.uDegree : spanEntry.vDegree
        const minDegree = evaluatesUFirst ? spanEntry.vDegree : spanEntry.uDegree
        // Same exact first-axis row retention as #evaluatePointAtSpans: Object.is keeps signed zero and NaN.
        let minCoefficients = spanEntry.pointPolynomialCoefficients
        if (minCoefficients === null || !Object.is(spanEntry.pointPolynomialParameter, maxParameter)) {
            const rowLength = dimension * (minDegree + 1)
            if (gridColumn?.spanPolynomial === spanEntry && Object.is(gridColumn.polynomialParameter, maxParameter)) {
                minCoefficients = CachedSurfaceEvaluation.#storeRow(minCoefficients, gridColumn.coefficients, rowLength)
            } else {
                minCoefficients =
                    minCoefficients === null
                        ? BsplineSurfacePolynomial.evaluateCachePolynomial(maxParameter, maxDegree, rowLength, spanEntry.cache)
                        : BsplineSurfacePolynomial.evaluateCachePolynomialInto(
                              maxParameter,
                              maxDegree,
                              rowLength,
                              spanEntry.cache,
                              minCoefficients
                          )
                if (gridColumn) {
                    gridColumn.spanPolynomial = spanEntry
                    gridColumn.polynomialParameter = maxParameter
                    gridColumn.coefficients = CachedSurfaceEvaluation.#storeRow(gridColumn.coefficients, minCoefficients, rowLength)
                }
            }
            spanEntry.pointPolynomialParameter = maxParameter
            spanEntry.pointPolynomialCoefficients = minCoefficients
        }
        const evaluated = BsplineSurfacePolynomial.evaluateCachePolynomialInto(
            minParameter,
            minDegree,
            dimension,
            minCoefficients,
            CachedSurfaceEvaluation.#homogeneousPoint
        )

        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        if (
            flags.bsplineCache &&
            Number.isFinite(flags.bsplineCacheU) &&
            Number.isFinite(flags.bsplineCacheV) &&
            Math.abs(uState.parameter - flags.bsplineCacheU) < 1e-14 &&
            Math.abs(vState.parameter - flags.bsplineCacheV) < 1e-14
        ) {
            CachedSurfaceEvaluation.#tracePoint(
                surface,
                uState.parameter,
                vState.parameter,
                uSpan,
                vSpan,
                uState.local,
                vState.local,
                spanEntry.cache,
                minCoefficients,
                evaluated
            )
        }

        CachedSurfaceEvaluation.#writePoint(evaluated, surface.weights ? 2 : 0, out, outOffset)
        return true
    }

    /**
     * Evaluates a B-spline surface and its first or second derivatives directly.
     * See {@link LocalSurfaceDerivatives.evaluate}.
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {{clampUv?: boolean, derivativeOrder?: 0|1|2, uSpan?: number, vSpan?: number}} [options] Evaluation options; second derivative is the default.
     * @returns {{point: number[], tangentU?: number[], tangentV?: number[], secondU?: number[], crossDerivative?: number[], secondV?: number[]}|null} State, or `null` when unsupported; point evaluation returns only the point and first derivative leaves second derivatives zero.
     */
    static evaluateLocalDerivativeState(surface, uv, options) {
        return LocalSurfaceDerivatives.evaluate(surface, uv, options)
    }

    /**
     * Evaluates a point after resolving the adaptor context and knot spans.
     * Only the returned XYZ escapes. The first-axis row is kept in storage owned by its span entry
     * (and copied into an owning grid column), so a later parameter overwrites it in place.
     * @param {object} surface Valid B-spline support.
     * The normalized U and V, and any grid-supplied local coordinates, are read from `#spanParameters`.
     * @param {object|null} surfaceContext Adaptor context for this exact support, or null.
     * @param {number} uSpan Located flat U knot interval.
     * @param {number} vSpan Located flat V knot interval.
     * @param {{derivativePoint?: boolean}} options point evaluation versus derivative-point arithmetic mode.
     * @param {boolean} hasGridLocalU Whether `#spanParameters[2]` holds the grid-computed local U coordinate.
     * @param {boolean} hasGridLocalV Whether `#spanParameters[3]` holds the grid-computed local V coordinate.
     * @param {import('./types.mjs').GridColumnPolynomial|null} gridColumn Grid column retaining one first-axis row, or null.
     * @param {Float64Array|number[]|null} [out=null] Packed XYZ destination, or null to return an owned result.
     * @param {number} [outOffset=0] Index of X in `out`.
     * @returns {Float64Array|number[]|null} Independently owned result, `out` after writing XYZ, or null for an invalid span.
     */
    static #evaluatePointAtSpans(
        surface, surfaceContext, uSpan, vSpan, options, hasGridLocalU, hasGridLocalV, gridColumn, out = null, outOffset = 0
    ) {
        const parameters = CachedSurfaceEvaluation.#spanParameters
        const u = parameters[0]
        const v = parameters[1]
        const gridLocalU = parameters[2]
        const gridLocalV = parameters[3]
        let spanEntry = surfaceContext?.getPolynomialEntry(uSpan, vSpan)
        if (spanEntry === undefined) {
            spanEntry = CachedSurfaceEvaluation.#resolvePrivateSpanPolynomial(surface, uSpan, vSpan)
            if (!spanEntry) {
                return null
            }
            surfaceContext?.setPolynomialEntry(uSpan, vSpan, spanEntry)
        }
        const { cache, dimension, uDegree, vDegree, centerU, centerV, halfSpanU, halfSpanV, maxDegreeAxis } = spanEntry
        // B-spline surface patch cache uses reciprocal multiplication for first and second derivatives parameter normalization.
        // A point-only consumer of that state must retain it, including rational conversion,
        // even though the unused derivative polynomials need not be evaluated.
        // A grid coordinate is used as supplied; only an absent one is computed here.
        const locals = CachedSurfaceEvaluation.#localParameters
        if (!hasGridLocalU) {
            locals[0] = options.derivativePoint ? (u - centerU) * spanEntry.inverseHalfSpanU : (u - centerU) / halfSpanU
        } else {
            locals[0] = gridLocalU
        }
        if (!hasGridLocalV) {
            locals[1] = options.derivativePoint ? (v - centerV) * spanEntry.inverseHalfSpanV : (v - centerV) / halfSpanV
        } else {
            locals[1] = gridLocalV
        }
        const localU = locals[0]
        const localV = locals[1]
        const evaluatesUFirst = maxDegreeAxis === 'u'
        const maxParameter = evaluatesUFirst ? localU : localV
        const minParameter = evaluatesUFirst ? localV : localU
        const maxDegree = evaluatesUFirst ? uDegree : vDegree
        const minDegree = evaluatesUFirst ? vDegree : uDegree
        // Grid edges repeatedly vary only the second tensor parameter. Keep one exact
        // first-axis result per span, like the intermediate row in local surface polynomial evaluation.
        // Object.is retains signed zero; no UV quantization or reassociation is involved.
        // The row is a pure function of the immutable span cache and this parameter.
        let minCoefficients = spanEntry.pointPolynomialCoefficients
        if (minCoefficients === null || !Object.is(spanEntry.pointPolynomialParameter, maxParameter)) {
            const rowLength = dimension * (minDegree + 1)
            if (gridColumn?.spanPolynomial === spanEntry && Object.is(gridColumn.polynomialParameter, maxParameter)) {
                minCoefficients = CachedSurfaceEvaluation.#storeRow(minCoefficients, gridColumn.coefficients, rowLength)
            } else {
                minCoefficients =
                    minCoefficients === null
                        ? BsplineSurfacePolynomial.evaluateCachePolynomial(maxParameter, maxDegree, rowLength, cache)
                        : BsplineSurfacePolynomial.evaluateCachePolynomialInto(maxParameter, maxDegree, rowLength, cache, minCoefficients)
                if (gridColumn) {
                    gridColumn.spanPolynomial = spanEntry
                    gridColumn.polynomialParameter = maxParameter
                    gridColumn.coefficients = CachedSurfaceEvaluation.#storeRow(gridColumn.coefficients, minCoefficients, rowLength)
                }
            }
            spanEntry.pointPolynomialParameter = maxParameter
            spanEntry.pointPolynomialCoefficients = minCoefficients
        }
        // Evaluate the four homogeneous components together before
        // dividing XYZ by W. The intermediate only needs storage for tracing.
        if (dimension === 4 && BsplineEvaluationTrace.isSurfaceQuiet && surface.weights) {
            const point = CachedSurfaceEvaluation.#evaluateHomogeneousPoint(
                minParameter, minDegree, minCoefficients, options.derivativePoint, out, outOffset
            )
            CachedSurfaceEvaluation.#writtenLength = 3
            return point
        }
        // Owned XYZ results are returned as evaluated. A homogeneous or packed result is only an intermediate.
        const evaluated =
            dimension === 3 && out === null
                ? BsplineSurfacePolynomial.evaluateCachePolynomial(minParameter, minDegree, dimension, minCoefficients)
                : BsplineSurfacePolynomial.evaluateCachePolynomialInto(minParameter, minDegree, dimension, minCoefficients, CachedSurfaceEvaluation.#homogeneousPoint)

        const { bsplineCache: traceCache, bsplineCacheU: debugCacheU, bsplineCacheV: debugCacheV } = BsplineEvaluationTrace.resolveTraceFlags()
        if (
            traceCache &&
            Number.isFinite(debugCacheU) &&
            Number.isFinite(debugCacheV) &&
            Math.abs(u - debugCacheU) < 1e-14 &&
            Math.abs(v - debugCacheV) < 1e-14
        ) {
            CachedSurfaceEvaluation.#tracePoint(surface, u, v, uSpan, vSpan, localU, localV, cache, minCoefficients, evaluated)
        }

        if (out !== null) {
            CachedSurfaceEvaluation.#writePoint(evaluated, surface.weights ? (options.derivativePoint ? 1 : 2) : 0, out, outOffset)
            // Length of the array the owning variant returns below; only its first three components are written.
            CachedSurfaceEvaluation.#writtenLength = surface.weights ? 3 : dimension
            return out
        }
        if (surface.weights) {
            if (options.derivativePoint) {
                const inverse = 1 / evaluated[3]
                return [evaluated[0] * inverse, evaluated[1] * inverse, evaluated[2] * inverse]
            }
            // Local surface polynomial evaluation calls coordinate division with the actual weight.
            // Small valid rational weights must not replace the homogeneous divisor.
            return [evaluated[0] / evaluated[3], evaluated[1] / evaluated[3], evaluated[2] / evaluated[3]]
        }
        // The non-rational polynomial already owns an independent XYZ result. A homogeneous
        // entry reached through an unweighted descriptor still returns its own four components.
        return dimension === 3 ? evaluated : evaluated.slice(0, dimension)
    }

    /**
     * Evaluates the second polynomial and writes its Cartesian coordinates.
     * @param {number} parameter Normalized parameter of the lower degree axis.
     * @param {number} degree Degree of the lower degree axis.
     * @param {number[]} coefficients Homogeneous coefficients from the first polynomial evaluation polynomial.
     * @param {boolean|undefined} derivativePoint Multiply by the reciprocal weight for derivative state points only.
     * @param {Float64Array|number[]|null} out Packed destination, or null to allocate a point.
     * @param {number} offset Index of X in the destination.
     * @returns {number[]|Float64Array} Independently owned point or the caller's packed destination.
     */
    static #evaluateHomogeneousPoint(parameter, degree, coefficients, derivativePoint, out, offset) {
        let source = degree * 4
        let x = coefficients[source]
        let y = coefficients[source + 1]
        let z = coefficients[source + 2]
        let weight = coefficients[source + 3]
        for (let power = degree; power > 0; power -= 1) {
            source -= 4
            x = x * parameter + coefficients[source]
            y = y * parameter + coefficients[source + 1]
            z = z * parameter + coefficients[source + 2]
            weight = weight * parameter + coefficients[source + 3]
        }
        // Local surface polynomial differentiation and local second-order evaluation multiply by the reciprocal weight.
        if (derivativePoint) {
            const inverse = 1 / weight
            x *= inverse
            y *= inverse
            z *= inverse
        } else {
            x /= weight
            y /= weight
            z /= weight
        }
        if (out === null) {
            return [x, y, z]
        }
        out[offset] = x
        out[offset + 1] = y
        out[offset + 2] = z
        return out
    }

    /**
     * Records a selected cached point for TRACE_CACHE before rational conversion.
     * @param {object} surface Valid B-spline support.
     * @param {number} u Normalized U parameter.
     * @param {number} v Normalized V parameter.
     * @param {number} uSpan Located flat U knot interval.
     * @param {number} vSpan Located flat V knot interval.
     * @param {number} localU Local U coordinate in the span polynomial.
     * @param {number} localV Local V coordinate in the span polynomial.
     * @param {number[]} cache Span polynomial coefficients.
     * @param {number[]} minCoefficients First-axis row evaluated at this node.
     * @param {number[]} evaluated Evaluated XYZ or homogeneous components; serialized immediately, not retained.
     * @returns {void}
     */
    static #tracePoint(surface, u, v, uSpan, vSpan, localU, localV, cache, minCoefficients, evaluated) {
        const spanStartU = surface.uKnotVector[uSpan]
        const spanStartV = surface.vKnotVector[vSpan]
        const spanLengthU = surface.uKnotVector[uSpan + 1] - spanStartU
        const spanLengthV = surface.vKnotVector[vSpan + 1] - spanStartV
        console.log(
            'TRACE_CACHE',
            JSON.stringify({
                u,
                v,
                uSpan,
                vSpan,
                spanStartU,
                spanLengthU,
                spanStartV,
                spanLengthV,
                localU,
                localV,
                uKnotVector: surface.uKnotVector,
                firstColumnPoles: surface.controlPoints.map((row) => row[0]),
                cache,
                minCoefficients,
                evaluated
            })
        )
    }

    /**
     * Stores the Cartesian point using the weight conversion appropriate to the evaluation mode.
     * @param {number[]} evaluated Evaluated XYZ or homogeneous components.
     * @param {0|1|2} division 0 copies XYZ, 1 multiplies by the reciprocal weight (derivative-point state),
     * 2 divides by the actual weight (coordinate division in local surface polynomial evaluation).
     * @param {Float64Array|number[]} out Packed destination.
     * @param {number} offset Index receiving X.
     * @returns {void}
     */
    static #writePoint(evaluated, division, out, offset) {
        if (division === 1) {
            const inverse = 1 / evaluated[3]
            out[offset] = evaluated[0] * inverse
            out[offset + 1] = evaluated[1] * inverse
            out[offset + 2] = evaluated[2] * inverse
        } else if (division === 2) {
            out[offset] = evaluated[0] / evaluated[3]
            out[offset + 1] = evaluated[1] / evaluated[3]
            out[offset + 2] = evaluated[2] / evaluated[3]
        } else {
            out[offset] = evaluated[0]
            out[offset + 1] = evaluated[1]
            out[offset + 2] = evaluated[2]
        }
    }

    /**
     * Copies one first-axis coefficient row into storage owned by a span entry or grid column.
     * @param {number[]|null} target Owner's existing row storage, or null before its first row.
     * @param {number[]} source Row to copy; never the target itself.
     * @param {number} length Number of scalars in the row.
     * @returns {number[]} Target storage holding the copied row, newly allocated when absent or differently sized.
     */
    static #storeRow(target, source, length) {
        if (!target || target.length !== length) {
            return source.slice(0, length)
        }
        for (let index = 0; index < length; index += 1) {
            target[index] = source[index]
        }
        return target
    }

    /**
     * Evaluates a B-spline surface point and derivatives through the cached polynomial path.
     * The result is {@link CachedSurfaceEvaluation.evaluateCachedDerivativeStateInto} copied into owned vectors.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number[]} uv Surface parameters.
     * @param {number} [derivativeOrder=1] Highest partial-derivative order to evaluate.
     * @param {{clampUv?: boolean, evaluationContext?: object}} [options] Evaluation options.
     * @returns {{point: number[], tangentU: number[], tangentV: number[], secondU: number[], crossDerivative: number[], secondV: number[]}|null} Cached derivative state, or `null` when unsupported.
     */
    static evaluateCachedDerivativeState(surface, uv, derivativeOrder = 1, options = CachedSurfaceEvaluation.#NO_OPTIONS) {
        // Filled and read back before any other evaluation can run.
        const state = CachedSurfaceEvaluation.#packedState
        if (!CachedSurfaceEvaluation.evaluateCachedDerivativeStateInto(surface, uv, derivativeOrder, options, state)) {
            return null
        }
        return {
            point: [state[0], state[1], state[2]],
            tangentU: [state[3], state[4], state[5]],
            tangentV: [state[6], state[7], state[8]],
            secondU: [state[9], state[10], state[11]],
            crossDerivative: [state[12], state[13], state[14]],
            secondV: [state[15], state[16], state[17]]
        }
    }

    /**
     * Writes the cached B-spline surface patch cache point and derivatives of one UV into packed storage.
     * Orders above the request are positive zero vectors, as in the owning variant.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {ArrayLike<number>} uv Surface parameters; only indices 0 and 1 are read, before anything is written.
     * @param {number} derivativeOrder Highest partial-derivative order to evaluate, clamped to zero through two.
     * @param {{clampUv?: boolean, evaluationContext?: object}} options Evaluation options.
     * @param {import('./types.mjs').PackedDerivativeState} out Destination for the eighteen state components.
     * @returns {boolean} Whether a state was written; false exactly where the owning variant returns null.
     */
    static evaluateCachedDerivativeStateInto(surface, uv, derivativeOrder, options, out) {
        if (!surface || !Array.isArray(surface.controlPoints) || surface.controlPoints.length === 0) {
            return false
        }

        const clampUv = options.clampUv !== false
        const u = BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.uPeriodic, surface.uDomain, uv[0], clampUv)
        const v = BsplineSurfaceBasisCache.resolveEvaluationParameter(surface.vPeriodic, surface.vDomain, uv[1], clampUv)
        const surfaceContext = resolveBsplineSurfaceEvaluationContext(surface, options)?.resolveSurface(surface) ?? null
        const spanParameters = CachedSurfaceEvaluation.#spanParameters
        spanParameters[0] = u
        spanParameters[1] = v
        const spans =
            typeof u === 'number' && typeof v === 'number'
                ? surfaceContext?.resolveAdaptorSpansAt(spanParameters)
                : CachedSurfaceEvaluation.#resolveNonNumericSpans(surface, surfaceContext, u, v)
        const uSpan = spans ? spans[0] : BsplineSurfacePolynomial.locateCacheSpanAt(surface.uKnotVector, surface.uDegree, spanParameters, 0)
        const vSpan = spans ? spans[1] : BsplineSurfacePolynomial.locateCacheSpanAt(surface.vKnotVector, surface.vDegree, spanParameters, 1)
        if (uSpan === null || vSpan === null) {
            return false
        }

        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 2))

        let spanEntry = surfaceContext?.getPolynomialEntry(uSpan, vSpan)
        if (spanEntry === undefined) {
            spanEntry = CachedSurfaceEvaluation.#resolvePrivateSpanPolynomial(surface, uSpan, vSpan)
            if (!spanEntry) {
                return false
            }
            surfaceContext?.setPolynomialEntry(uSpan, vSpan, spanEntry)
        }
        const { cache, dimension, uDegree, vDegree, centerU, centerV, halfSpanU, halfSpanV, inverseHalfSpanU, inverseHalfSpanV, maxDegreeAxis } =
            spanEntry
        const localU = maxDerivativeOrder > 0 ? (u - centerU) * inverseHalfSpanU : (u - centerU) / halfSpanU
        const localV = maxDerivativeOrder > 0 ? (v - centerV) * inverseHalfSpanV : (v - centerV) / halfSpanV

        const { bsplineCache: traceCache, bsplineCacheU: debugCacheU, bsplineCacheV: debugCacheV } = BsplineEvaluationTrace.resolveTraceFlags()
        if (
            traceCache &&
            Number.isFinite(debugCacheU) &&
            Number.isFinite(debugCacheV) &&
            Math.abs(u - debugCacheU) < 1e-14 &&
            Math.abs(v - debugCacheV) < 1e-14
        ) {
            const traced = SurfaceCacheDerivativeTrace.evaluate(
                surface, u, v, uSpan, vSpan, spanEntry, localU, localV, maxDerivativeOrder
            )
            const vectors = [traced.point, traced.tangentU, traced.tangentV, traced.secondU, traced.crossDerivative, traced.secondV]
            for (let vector = 0; vector < 6; vector += 1) {
                out[vector * 3] = vectors[vector][0]
                out[vector * 3 + 1] = vectors[vector][1]
                out[vector * 3 + 2] = vectors[vector][2]
            }
            return true
        }

        const evaluatesUFirst = maxDegreeAxis === 'u'
        const maxParameter = evaluatesUFirst ? localU : localV
        const minParameter = evaluatesUFirst ? localV : localU
        const maxDegree = evaluatesUFirst ? uDegree : vDegree
        const minDegree = evaluatesUFirst ? vDegree : uDegree
        // Surface polynomial evaluation: one outer-axis derivative row per order, then the
        // inner-axis derivatives of each row. A returned partial of total order n only depends on
        // homogeneous partials of total order <= n, so row a keeps inner orders through n - a.
        // Partial (a, b) occupies `dimension` scalars at ((a * 3) + b) * dimension.
        const rowDimension = dimension * (minDegree + 1)
        const rows = BsplineSurfacePolynomial.ensureScratch(CachedSurfaceEvaluation.#derivativeRows, (maxDerivativeOrder + 1) * rowDimension)
        const partials = BsplineSurfacePolynomial.ensureScratch(CachedSurfaceEvaluation.#partials, 9 * dimension)
        // Outer then inner local coordinate; the polynomial evaluators read them from this storage.
        const localParameters = CachedSurfaceEvaluation.#localParameters
        localParameters[0] = maxParameter
        localParameters[1] = minParameter
        BsplineSurfacePolynomial.evaluateCachePolynomialDerivativesInto(localParameters, 0, maxDegree, rowDimension, cache, 0, maxDerivativeOrder, rows, 0)
        for (let maxOrder = 0; maxOrder <= maxDerivativeOrder; maxOrder += 1) {
            const rowOffset = maxOrder * rowDimension
            const partialOffset = maxOrder * 3 * dimension
            if (dimension === 3) {
                BsplineSurfacePolynomial.evaluateThreeComponentCachePolynomialDerivativesInto(
                    localParameters, 1, minDegree, rows, rowOffset, maxDerivativeOrder - maxOrder, partials, partialOffset
                )
            } else {
                BsplineSurfacePolynomial.evaluateCachePolynomialDerivativesInto(
                    localParameters, 1, minDegree, dimension, rows, rowOffset, maxDerivativeOrder - maxOrder, partials, partialOffset
                )
            }
        }
        if (dimension === 4 && maxDerivativeOrder > 0) {
            CachedSurfaceEvaluation.#convertHomogeneousPartials(partials, maxDerivativeOrder)
        }

        if (dimension === 4 && maxDerivativeOrder === 0) {
            out[0] = partials[0] / partials[3]
            out[1] = partials[1] / partials[3]
            out[2] = partials[2] / partials[3]
        } else {
            out[0] = partials[0]
            out[1] = partials[1]
            out[2] = partials[2]
        }
        // Outer-axis partials advance by three inner orders; absent orders become zero vectors.
        const outerFirst = 3 * dimension
        const innerFirst = dimension
        const hasFirst = maxDerivativeOrder >= 1
        const hasSecond = maxDerivativeOrder >= 2
        const uFirst = evaluatesUFirst ? outerFirst : innerFirst
        const vFirst = evaluatesUFirst ? innerFirst : outerFirst
        CachedSurfaceEvaluation.#writeScaledPartial(partials, hasFirst ? uFirst : -1, inverseHalfSpanU, out, 3)
        CachedSurfaceEvaluation.#writeScaledPartial(partials, hasFirst ? vFirst : -1, inverseHalfSpanV, out, 6)
        CachedSurfaceEvaluation.#writeScaledPartial(
            partials,
            hasSecond ? (evaluatesUFirst ? 2 * outerFirst : 2 * innerFirst) : -1,
            inverseHalfSpanU * inverseHalfSpanU,
            out,
            9
        )
        CachedSurfaceEvaluation.#writeScaledPartial(
            partials,
            maxDerivativeOrder === 2 ? outerFirst + innerFirst : -1,
            inverseHalfSpanU * inverseHalfSpanV,
            out,
            12
        )
        CachedSurfaceEvaluation.#writeScaledPartial(
            partials,
            hasSecond ? (evaluatesUFirst ? 2 * innerFirst : 2 * outerFirst) : -1,
            inverseHalfSpanV * inverseHalfSpanV,
            out,
            15
        )
        return true
    }

    /**
     * Writes one scaled XYZ partial read from scratch storage.
     * @param {number[]} partials Flat partial storage.
     * @param {number} offset First scalar of the partial, or -1 for an order above the request.
     * @param {number} scale Multiplier between local polynomial and surface parameter derivatives.
     * @param {import('./types.mjs').PackedDerivativeState} out Packed state receiving the vector.
     * @param {number} outOffset Index of the vector's X component in `out`.
     * @returns {void}
     */
    static #writeScaledPartial(partials, offset, scale, out, outOffset) {
        if (offset < 0) {
            out[outOffset] = 0
            out[outOffset + 1] = 0
            out[outOffset + 2] = 0
        } else {
            out[outOffset] = partials[offset] * scale
            out[outOffset + 1] = partials[offset + 1] * scale
            out[outOffset + 2] = partials[offset + 2] * scale
        }
    }

    /**
     * Applies rational surface differentiation to the flat triangular homogeneous partials in place.
     * This is {@link CachedSurfaceEvaluation.#convertHomogeneousBsplineCacheDerivatives} on storage where
     * partial (outer, inner) occupies four scalars at (outer * 3 + inner) * 4. Row `outer` holds inner
     * orders through `maxDerivativeOrder - outer`; every prior and weight read stays inside that triangle,
     * and only XYZ components are replaced, so later partials still read the original weights.
     * @param {number[]} partials Homogeneous partials in outer/inner axis order.
     * @param {number} maxDerivativeOrder Highest total derivative order, one or two.
     * @returns {void}
     */
    static #convertHomogeneousPartials(partials, maxDerivativeOrder) {
        const inverse = 1 / partials[3]
        for (let outer = 0; outer <= maxDerivativeOrder; outer += 1) {
            const rowLength = maxDerivativeOrder - outer + 1
            for (let inner = 0; inner < rowLength; inner += 1) {
                const derivative = (outer * 3 + inner) * 4
                for (let priorOuter = 0; priorOuter <= outer; priorOuter += 1) {
                    const weightOuter = outer - priorOuter
                    // Orders zero through two have one non-unit binomial coefficient, C(2, 1).
                    const outerFactor = outer === 2 && priorOuter === 1 ? 2 : 1
                    const count = priorOuter === outer ? inner : inner + 1
                    for (let priorInner = 0; priorInner < count; priorInner += 1) {
                        const innerFactor = inner === 2 && priorInner === 1 ? 2 : 1
                        const coefficient = outerFactor * innerFactor * partials[(weightOuter * 3 + inner - priorInner) * 4 + 3]
                        const prior = (priorOuter * 3 + priorInner) * 4
                        partials[derivative] -= coefficient * partials[prior]
                        partials[derivative + 1] -= coefficient * partials[prior + 1]
                        partials[derivative + 2] -= coefficient * partials[prior + 2]
                    }
                }
                partials[derivative] *= inverse
                partials[derivative + 1] *= inverse
                partials[derivative + 2] *= inverse
            }
        }
    }

    /**
     * Reuses the polynomial of an exact, unobserved STEP control net and span pair.
     * Each surface evaluator still locates its own spans, including its knot-side history.
     * @param {object} surface Working- or source-unit B-spline surface.
     * @param {number} uSpan Flat U knot interval already selected by this consumer.
     * @param {number} vSpan Flat V knot interval already selected by this consumer.
     * @returns {object|null} Coefficients for this particular span or null if invalid.
     */
    static #resolvePrivateSpanPolynomial(surface, uSpan, vSpan) {
        const owner = StepMeshingScope.surfacePolynomialState(StepGeometryScope.keySource(surface))
        if (!owner) {
            return CachedSurfaceEvaluation.#prepareBsplineSurfaceCachedSpanEntry(surface, uSpan, vSpan)
        }
        const storage = owner.surfacePolynomials ??= new SurfacePointAdaptorContext(surface)
        let entry = storage.getPolynomialEntry(uSpan, vSpan)
        if (entry === undefined) {
            entry = CachedSurfaceEvaluation.#prepareBsplineSurfaceCachedSpanEntry(surface, uSpan, vSpan)
            if (entry) {
                storage.setPolynomialEntry(uSpan, vSpan, entry)
            }
        }
        return entry
    }

    /**
     * Prepares span-center polynomial coefficients for one exact B-spline span pair.
     *
     * The statement order implements the uncached evaluator so storing the immutable result cannot change
     * the floating-point arithmetic used by geometric predicates.
     *
     * @param {object} surface B-spline surface descriptor.
     * @param {number} uSpan U knot span index.
     * @param {number} vSpan V knot span index.
     * @returns {import('./types.mjs').SurfaceSpanPolynomial|null} Prepared span entry, or null when unsupported.
     * @private
     */
    static #prepareBsplineSurfaceCachedSpanEntry(surface, uSpan, vSpan) {
        const spanStartU = surface.uKnotVector[uSpan]
        const spanStartV = surface.vKnotVector[vSpan]
        const spanLengthU = surface.uKnotVector[uSpan + 1] - spanStartU
        const spanLengthV = surface.vKnotVector[vSpan + 1] - spanStartV
        // B-spline surface patch cache normalizes by the selected knot interval in its own parameter units.
        if (!Number.isFinite(spanLengthU) || !Number.isFinite(spanLengthV) || spanLengthU === 0 || spanLengthV === 0) {
            return null
        }

        const halfSpanU = 0.5 * spanLengthU
        const halfSpanV = 0.5 * spanLengthV
        const centerU = spanStartU + halfSpanU
        const centerV = spanStartV + halfSpanV
        const dimension = surface.weights ? 4 : 3
        const inverseHalfSpanU = 1 / halfSpanU
        const inverseHalfSpanV = 1 / halfSpanV
        const uDegree = surface.uDegree
        const vDegree = surface.vDegree
        const uStart = uSpan - uDegree
        const vStart = vSpan - vDegree
        const uControlPointCount = surface.controlPoints.length
        const vControlPointCount = surface.controlPoints[0]?.length ?? 0
        if (
            uStart < 0 ||
            vStart < 0 ||
            (!surface.uPeriodic && uStart + uDegree >= uControlPointCount) ||
            (!surface.vPeriodic && vStart + vDegree >= vControlPointCount)
        ) {
            return null
        }

        const firstRowIndex = BsplineSurfaceBasisCache.resolveControlIndex(uStart, uControlPointCount, surface.uPeriodic)
        const firstRow = surface.controlPoints[firstRowIndex]
        if (!Array.isArray(firstRow)) {
            return null
        }

        const evaluatesUFirst = uDegree > vDegree
        const minDegree = evaluatesUFirst ? vDegree : uDegree
        const maxDegree = evaluatesUFirst ? uDegree : vDegree
        const minCenter = evaluatesUFirst ? centerV : centerU
        const maxCenter = evaluatesUFirst ? centerU : centerV
        const minHalfSpan = evaluatesUFirst ? halfSpanV : halfSpanU
        const maxHalfSpan = evaluatesUFirst ? halfSpanU : halfSpanV
        // The pole lattice, both knot windows and the transposed coefficients are synchronous
        // scratch. Only the exact-length coefficient table is retained by the entry.
        const minKnots = BsplineSurfacePolynomial.copyCacheKnots(
            evaluatesUFirst ? surface.vKnotVector : surface.uKnotVector,
            evaluatesUFirst ? vSpan : uSpan,
            minDegree,
            BsplineSurfacePolynomial.ensureScratch(CachedSurfaceEvaluation.#minKnots, 2 * minDegree)
        )
        const maxKnots = BsplineSurfacePolynomial.copyCacheKnots(
            evaluatesUFirst ? surface.uKnotVector : surface.vKnotVector,
            evaluatesUFirst ? uSpan : vSpan,
            maxDegree,
            BsplineSurfacePolynomial.ensureScratch(CachedSurfaceEvaluation.#maxKnots, 2 * maxDegree)
        )
        const maxPoleCount = maxDegree + 1
        const coefficientCount = (minDegree + 1) * maxPoleCount * dimension
        const poles = BsplineSurfacePolynomial.ensureScratch(CachedSurfaceEvaluation.#spanPoles, coefficientCount)
        let poleIndex = 0
        for (let minIndex = 0; minIndex <= minDegree; minIndex += 1) {
            for (let maxIndex = 0; maxIndex <= maxDegree; maxIndex += 1) {
                const uIndex = evaluatesUFirst ? maxIndex : minIndex
                const vIndex = evaluatesUFirst ? minIndex : maxIndex
                const rowIndex = BsplineSurfaceBasisCache.resolveControlIndex(uStart + uIndex, uControlPointCount, surface.uPeriodic)
                const columnIndex = BsplineSurfaceBasisCache.resolveControlIndex(vStart + vIndex, vControlPointCount, surface.vPeriodic)
                const point = surface.controlPoints[rowIndex]?.[columnIndex]
                if (!point) {
                    return null
                }

                // `?? 1` with a number tested first: the nullish test alone boxes a double loaded from a holey weight row.
                const storedWeight = surface.weights?.[rowIndex]?.[columnIndex]
                const weight = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                if (surface.weights) {
                    poles[poleIndex] = point[0] * weight
                    poles[poleIndex + 1] = point[1] * weight
                    poles[poleIndex + 2] = point[2] * weight
                    poles[poleIndex + 3] = weight
                    poleIndex += 4
                } else {
                    poles[poleIndex] = point[0]
                    poles[poleIndex + 1] = point[1]
                    poles[poleIndex + 2] = point[2]
                    poleIndex += 3
                }
            }
        }

        BsplineSurfacePolynomial.applyCacheBohm(minCenter, minDegree, minDegree, minKnots, dimension * maxPoleCount, poles)
        for (let minIndex = 0; minIndex <= minDegree; minIndex += 1) {
            const offset = minIndex * dimension * maxPoleCount
            // Surface patch cache construction passes the address of each row to Boehm knot-span reduction.
            BsplineSurfacePolynomial.convertOwnedSpan(maxCenter, maxDegree, maxKnots, dimension, poles, offset)
        }

        const coefficients = BsplineSurfacePolynomial.ensureScratch(CachedSurfaceEvaluation.#spanCoefficients, coefficientCount)
        let coefficientIndex = 0
        let maxDegreeFactor = 1
        for (let maxIndex = 0; maxIndex <= maxDegree; maxIndex += 1) {
            let minDegreeFactor = 1
            for (let minIndex = 0; minIndex <= minDegree; minIndex += 1) {
                const poleOffset = (minIndex * maxPoleCount + maxIndex) * dimension
                const coefficient = minDegreeFactor * maxDegreeFactor
                for (let axis = 0; axis < dimension; axis += 1) {
                    coefficients[coefficientIndex] = poles[poleOffset + axis] * coefficient
                    coefficientIndex += 1
                }
                minDegreeFactor *= minHalfSpan / (minIndex + 1)
            }
            maxDegreeFactor *= maxHalfSpan / (maxIndex + 1)
        }
        const cache = coefficients.slice(0, coefficientCount)

        return {
            cache,
            dimension,
            uDegree,
            vDegree,
            centerU,
            centerV,
            halfSpanU,
            halfSpanV,
            inverseHalfSpanU,
            inverseHalfSpanV,
            maxDegreeAxis: evaluatesUFirst ? 'u' : 'v',
            // Last point evaluation first-axis row: storage owned by this entry, overwritten for each new parameter.
            pointPolynomialParameter: 0,
            pointPolynomialCoefficients: null
        }
    }
}
