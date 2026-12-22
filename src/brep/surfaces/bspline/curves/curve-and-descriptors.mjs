import { evaluateLowDegreePoint } from './low-degree-points.mjs'
import { createProjectedSegmentSampler } from './projected-segment-sampler.mjs'
import { writeCartesianCubic } from './cartesian-cubic.mjs'
import { BsplineAdaptorBoundary } from '../adaptors/adaptor-boundary-state.mjs'
import { BsplineEvaluationTrace } from '../evaluation/evaluation-trace-context.mjs'
import { BsplineSpanDerivatives } from './span-derivatives.mjs'
import { BsplineSurfacePolynomial } from '../evaluation/surface-evaluation-polynomials.mjs'
import { BsplineBasis } from '../evaluation/basis-evaluation.mjs'
import { GeometryMath } from '../../analytic/vector-utils.mjs'
import { createPrivateCurveCacheEvaluator } from './private-curve-cache-evaluation.mjs'
import { resolveAdaptorCacheSpan } from '../adaptors/adaptor-cache.mjs'
import { BsplineCurveSpanEntries } from './curve-span-entries.mjs'

/** Evaluates B-spline curves with the polynomial and rational representations. */
export class BsplineCurve {
    // Synchronous work storage for B-spline evaluation and the located parameter/span of
    // B-spline evaluation setup. Each is written and consumed before any other evaluation.
    static #localPoles = []
    // The located parameter is kept as a raw double, and the cubic kernel reads it from here: a static
    // field holding a computed double would be boxed on the way into the uninlined kernel call.
    // Arithmetic consumers read this ToNumber copy; a located value that is not a number is retained
    // in #locatedValue for prepareEvaluation's result, which hands the original value out.
    static #located = new Float64Array(1)
    static #NUMERIC_LOCATION = Object.freeze({})
    static #locatedValue = BsplineCurve.#NUMERIC_LOCATION
    static #locatedSpan = 0
    static #cubicPoint = new Float64Array(3)

    /**
     * Prepares an ordered polyline projection search for a private 3D curve.
     * @param {object} curve Working curve owned by the projection.
     * @param {number[]} domain Trim bounds of the 3D curve evaluator.
     * @param {{span:number|null}} state Shared knot interval.
     * @param {object|null} input Private STEP evaluation lifetime.
     * @param {function(number):number[]} ordinary Full point evaluation dispatch for endpoints and unsupported intervals.
     * @returns {import('./types.mjs').ProjectedSegmentSampler|null} Segment search, or null for ordinary evaluation.
     */
    static createSegmentSampler(curve, domain, state, input, ordinary) {
        return createProjectedSegmentSampler(curve, domain, state, input, BsplineCurveSpanEntries.resolve, ordinary)
    }

    /**
     * Evaluates one B-spline curve point with its retained endpoint and periodic parameter rules.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Curve parameter.
     * @returns {number[]} Evaluated curve point.
     */
    static evaluatePoint(curve, parameter) {
        const inputParameter = parameter
        parameter = BsplineCurve.#normalizeTransferredBsplineCurveParameter(curve, parameter)
        if (curve?.type !== 'bspline_curve') {
            return [0, 0, 0]
        }
        // 3D curve evaluator selects its local boundary evaluator using the original trim parameter.
        if (curve.periodic === true) {
            return BsplineCurve.evaluateAdaptorPoint(curve, inputParameter)
        }

        const controlPointCount = curve.controlPoints.length
        const degree = Math.max(0, Math.min(curve.degree, curve.periodic === true ? controlPointCount : controlPointCount - 1))
        if (degree === 0) {
            return curve.controlPoints[0]?.slice() ?? [0, 0, 0]
        }

        const domainStart = curve.domain?.[0] ?? 0
        const domainEnd = curve.domain?.[1] ?? domainStart
        const endpointPole = BsplineCurve.#resolveClampedBsplineCurveEndpointPole(curve, parameter, degree, domainStart, domainEnd)
        if (endpointPole) {
            return endpointPole
        }

        const cachedDerivatives = BsplineCurve.#evaluateBsplineCurveCachedDerivatives(curve, parameter, 0)
        if (cachedDerivatives) {
            return cachedDerivatives[0]
        }

        const clampedParameter = Math.min(Math.max(parameter, domainStart), domainEnd)
        const span = GeometryMath.findBsplineSpan(curve.knotVector, BsplineCurve.#resolveBsplineCurveLastSpan(curve, degree, controlPointCount), degree, clampedParameter)
        const points = []

        for (let pointIndex = 0; pointIndex <= degree; pointIndex += 1) {
            const controlPointIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, span - degree + pointIndex, controlPointCount)
            const controlPoint = curve.controlPoints[controlPointIndex]
            const weight = curve.weights?.[controlPointIndex]
            points.push(
                weight === undefined
                    ? controlPoint.slice()
                    : [controlPoint[0] * weight, controlPoint[1] * weight, controlPoint[2] * weight, weight]
            )
        }

        for (let level = 1; level <= degree; level += 1) {
            for (let pointIndex = degree; pointIndex >= level; pointIndex -= 1) {
                const knotIndex = span - degree + pointIndex
                const denominator = curve.knotVector[knotIndex + degree - level + 1] - curve.knotVector[knotIndex]
                const alpha = denominator === 0 ? 0 : (clampedParameter - curve.knotVector[knotIndex]) / denominator
                points[pointIndex] = GeometryMath.interpolatePoint(points[pointIndex - 1], points[pointIndex], alpha)
            }
        }

        if (!curve.weights) {
            return points[degree]
        }

        const weightedPoint = points[degree]
        if (Math.abs(weightedPoint[3]) < 1e-9) {
            return weightedPoint.slice(0, 3)
        }

        return [weightedPoint[0] / weightedPoint[3], weightedPoint[1] / weightedPoint[3], weightedPoint[2] / weightedPoint[3]]
    }

    /**
     * Evaluates a B-spline point directly from the active knot span.
     *
     * B-spline curve point evaluation does not use the adaptor polynomial cache. It builds the active local
     * knot and pole arrays, then repeatedly blends each pole as `pole * X + (1 - X) * nextPole`.
     * Keeping that operation order matters even for a nominally constant coordinate because the two
     * products can round before they are added. Shape healing uses this path when it generates the 3D
     * samples that are projected into a stored pcurve.
     *
     * @param {import('./types.mjs').PointCurve|null|undefined} curve B-spline in its original coordinate system.
     * @param {number} parameter Requested parameter in the basis units.
     * @param {{clampParameter?: boolean, locateParameter?: boolean, adaptorBounds?: number[]}} [options={}] Clamp to the curve by
     * default. An adaptor interval selects one-sided evaluation at trim endpoints and locateParameter enables knot coincidence.
     * @param {?number} [flatSpan=null] Supplied flat span for B-spline curve point evaluation grid evaluation.
     * @returns {number[]} Independent XYZ position, or the origin if no B-spline was supplied.
     */
    static evaluateParametricPosition(curve, parameter, options = {}, flatSpan = null) {
        if (curve?.type !== 'bspline_curve') {
            return [0, 0, 0]
        }

        return BsplineCurve.#evaluatePosition(curve, parameter, options, flatSpan)
    }

    /**
     * Uses local evaluation at trim endpoints and a cached polynomial in the interior.
     * Global curve distance search measures its distance lattice through this adaptor; its root
     * function evaluates second derivative independently, while pcurve construction uses direct point evaluation.
     * @param {object} curve Working B-spline curve descriptor.
     * @param {number} parameter Retained curve parameter.
     * @param {number[]|null} [adaptorBounds=null] Adaptor interval, including extrema extension.
     * @param {object|null} [cacheIdentity=null] Independent identity for one adaptor lifetime.
     * @param {object|null} [adaptorCache=null] Mutable span state for one adaptor.
     * @returns {number[]} Adaptor point.
     */
    static evaluateAdaptorPoint(curve, parameter, adaptorBounds = null, cacheIdentity = null, adaptorCache = null) {
        const domain = adaptorBounds ?? curve.domain
        if (adaptorCache === null && Array.isArray(domain)) {
            const entry = BsplineCurveSpanEntries.interiorEntry(curve, parameter, domain, cacheIdentity, false)
            if (entry !== null) {
                return BsplineCurveSpanEntries.evaluatePointAtParameter(entry, parameter)
            }
        }
        if (domain?.includes(parameter)) {
            return BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false, adaptorBounds: domain })
        }
        const point = BsplineCurve.#evaluateBsplineCurveCachedPoint(curve, parameter, domain, false, null, null, cacheIdentity, null, adaptorCache)
        return point ?? BsplineCurve.evaluateDerivatives(curve, parameter, 0, { clampParameter: false, adaptorBounds: domain })[0]
    }

    /**
     * Runs {@link BsplineCurve.evaluateAdaptorPoint} for a caller that reads the point immediately.
     * Interior evaluation writes its XYZ into `out`. Local endpoint evaluation, tracing and
     * the derivative fallback return their own newly owned point instead, exactly as the owning variant.
     * @param {object} curve Working B-spline curve descriptor.
     * @param {number} parameter Retained curve parameter.
     * @param {number[]|null} adaptorBounds Adaptor interval, or null for the descriptor's domain.
     * @param {object|null} cacheIdentity Independent identity for one adaptor lifetime, or null.
     * @param {number[]|Float64Array} out Caller-owned XYZ destination, separate from the curve data.
     * @param {number} offset Index receiving X; Y and Z follow it.
     * @returns {number[]|Float64Array} `out` holding the point, or a newly owned point from another path.
     */
    static writeAdaptorPoint(curve, parameter, adaptorBounds, cacheIdentity, out, offset) {
        const domain = adaptorBounds ?? curve.domain
        if (Array.isArray(domain)) {
            const entry = BsplineCurveSpanEntries.interiorEntry(curve, parameter, domain, cacheIdentity, false)
            if (entry !== null) {
                BsplineCurveSpanEntries.writePointAtParameter(entry, parameter, out, offset)
                return out
            }
        }
        if (domain?.includes(parameter)) {
            return BsplineCurve.evaluateParametricPosition(curve, parameter, { clampParameter: false, adaptorBounds: domain })
        }
        const point = BsplineCurve.#evaluateBsplineCurveCachedPoint(
            curve,
            parameter,
            domain,
            false,
            null,
            null,
            cacheIdentity,
            null,
            null,
            out,
            offset,
            3
        )
        return point ?? BsplineCurve.evaluateDerivatives(curve, parameter, 0, { clampParameter: false, adaptorBounds: domain })[0]
    }

    /**
     * Writes a 2D curve point into two consecutive coordinates. The polynomial
     * and its trim interval belong to the same adaptor as repeated calls to evaluateAdaptorPoint.
     * @param {import('../../../topology/wires/types.mjs').StoredWireSpline} curve Stored parameter-space B-spline.
     * @param {number} parameter Requested curve parameter in the basis units.
     * @param {number[]} bounds Trim interval for the local position evaluation endpoint dispatch.
     * @param {object|null} cacheIdentity Identity of the adaptor owning the span polynomials, or null for the curve's own cache.
     * @param {number[]|Float64Array} out Caller-owned UV destination, separate from the curve data.
     * @param {number} offset Index of the first of two writable coordinates.
     * @returns {void}
     */
    static writeAdaptorUv(curve, parameter, bounds, cacheIdentity, out, offset) {
        const entry = BsplineCurveSpanEntries.interiorEntry(curve, parameter, bounds, cacheIdentity, true)
        if (entry !== null) {
            BsplineCurveSpanEntries.writeUvAtParameter(entry, parameter, out, offset)
            return
        }
        let point
        if (bounds.includes(parameter)) {
            point = BsplineCurve.evaluateAdaptorPoint(curve, parameter, bounds, cacheIdentity)
        } else {
            point = BsplineCurve.#evaluateBsplineCurveCachedPoint(curve, parameter, bounds, false, null, null, cacheIdentity, null, null, out, offset)
            if (point === out) {
                return
            }
            point ??= BsplineCurve.evaluateDerivatives(curve, parameter, 0, { clampParameter: false, adaptorBounds: bounds })[0]
        }
        out[offset] = point[0]
        out[offset + 1] = point[1]
    }

    /**
     * Prepares the parameter, span and local knots shared by scalar and tensor iso evaluation.
     * B-spline isocurve extraction locates this interval once before evaluating its complete pole lattice.
     * @param {object} curve Curve descriptor containing the fixed-axis poles and knots.
     * @param {number} parameter Fixed parameter.
     * @param {object} [options={}] Evaluation options.
     * @param {number} [boundaryParameter=parameter] Original parameter before periodic normalization.
     * @param {boolean} [directPointEvaluation=false] Whether direct B-spline curve point evaluation supplies the parameter.
     * @param {?number} [flatSpan=null] Valid supplied B-spline curve evaluation span; retains its already adjusted parameter.
     * @returns {{evaluatedParameter: number, controlPointStart: number, localKnots: number[]}} Local evaluation interval.
     */
    static prepareEvaluation(
        curve,
        parameter,
        options = {},
        boundaryParameter = parameter,
        directPointEvaluation = false,
        flatSpan = null
    ) {
        const controlPointCount = curve.controlPoints.length
        const degree = Math.max(0, Math.min(Number(curve.degree) || 0, curve.periodic === true ? controlPointCount : controlPointCount - 1))
        BsplineCurve.#locateEvaluation(curve, parameter, options, boundaryParameter, directPointEvaluation, flatSpan, controlPointCount, degree)
        const span = BsplineCurve.#locatedSpan
        const located = BsplineCurve.#locatedValue
        return {
            evaluatedParameter: located === BsplineCurve.#NUMERIC_LOCATION ? BsplineCurve.#located[0] : located,
            controlPointStart: span - degree,
            localKnots: BsplineSurfacePolynomial.buildCacheKnots(curve.knotVector, span, degree)
        }
    }

    /**
     * Resolves the basis parameter and flat-knot span for B-spline evaluation setup.
     * @param {object} curve B-spline with its expanded knot vector and trim domain.
     * @param {number} parameter Requested basis parameter before periodic normalization.
     * @param {{clampParameter?: boolean, adaptorBounds?: number[], locateParameter?: boolean}} options Evaluation options.
     * @param {number} boundaryParameter Original trim parameter for side selection at exact endpoints.
     * @param {boolean} directPointEvaluation Whether the direct point evaluation normalization applies.
     * @param {number|null} flatSpan Flat interval supplied by a grid evaluator, or null.
     * @param {number} controlPointCount Number of principal curve poles.
     * @param {number} degree Validated degree of the local basis.
     * @returns {void} Stores the adjusted parameter and zero-based flat-knot span in the located-result fields,
     * which the caller reads before any other evaluation.
     */
    static #locateEvaluation(curve, parameter, options, boundaryParameter, directPointEvaluation, flatSpan, controlPointCount, degree) {
        // Knot span lookup computes its knot epsilon from U before
        // Periodic parameter wrapping wraps that value into the periodic support.
        const inputParameter = parameter
        // B-spline evaluation setup keeps a supplied valid flat span and parameter.
        const hasFlatSpan =
            Number.isInteger(flatSpan) && flatSpan >= curve.degree && flatSpan < curve.knotVector.length - curve.degree
        // B-spline curve point evaluation uses knot span lookup/periodic parameter wrapping.
        // Curve span cache parameters deliberately uses a different normalization at
        // exact negative period multiples; keep its cached evaluator separate.
        parameter = hasFlatSpan
            ? parameter
            : directPointEvaluation && curve?.periodic === true
              ? BsplineAdaptorBoundary.normalizeBsplineCurveLocalParameter(curve, parameter)
              : BsplineCurve.#normalizeTransferredBsplineCurveParameter(curve, parameter)
        // Each bound is read inside its guard: joining a float64 element with the undefined
        // of a skipped optional chain would force the value into a heap number.
        const domain = curve.domain
        const knotVector = curve.knotVector
        let domainStart = 0
        let domainEnd = 0
        let hasDomainStart = false
        let hasDomainEnd = false
        if (domain !== null && domain !== undefined) {
            const first = domain[0]
            if (first !== null && first !== undefined) {
                domainStart = first
                hasDomainStart = true
            }
            const last = domain[1]
            if (last !== null && last !== undefined) {
                domainEnd = last
                hasDomainEnd = true
            }
        }
        if (!hasDomainStart && knotVector !== null && knotVector !== undefined) {
            const first = knotVector[degree]
            if (first !== null && first !== undefined) {
                domainStart = first
            }
        }
        if (!hasDomainEnd) {
            domainEnd = domainStart
            if (knotVector !== null && knotVector !== undefined) {
                const last = knotVector[knotVector.length - degree - 1]
                if (last !== null && last !== undefined) {
                    domainEnd = last
                }
            }
        }
        // B-spline curve point evaluation and knot span lookup evaluate a periodic
        // curve on its basis period. The adaptor's trimmed domain may cross that
        // period, so clamping the wrapped parameter to it would change the point.
        let evaluatedParameter =
            options?.clampParameter === false || curve.periodic === true ? parameter : Math.min(Math.max(parameter, domainStart), domainEnd)
        const boundaryState = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, evaluatedParameter, options?.adaptorBounds, boundaryParameter)
        if (boundaryState) {
            evaluatedParameter = boundaryState.parameter
        }
        const span =
            boundaryState?.span ??
            (hasFlatSpan ? flatSpan : null) ??
            (options?.locateParameter === true
                ? BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, degree, evaluatedParameter, inputParameter)
                : null) ??
            GeometryMath.findBsplineSpan(curve.knotVector, BsplineCurve.#resolveBsplineCurveLastSpan(curve, degree, controlPointCount), degree, evaluatedParameter)
        BsplineCurve.#located[0] = evaluatedParameter
        BsplineCurve.#locatedValue = typeof evaluatedParameter === 'number' ? BsplineCurve.#NUMERIC_LOCATION : evaluatedParameter
        BsplineCurve.#locatedSpan = span
    }

    /**
     * Evaluates the first curve derivatives of one B-spline curve exactly from its basis functions.
     *
     * The meshing parity work needs the same derivative-driven curve stepping The algorithm uses in
     * tangential deflection sampling. Reusing basis-function derivatives avoids the finite-difference
     * drift that appears on tight curve-on-surface rail trims.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Curve parameter value.
     * @param {number} [derivativeOrder=2] Highest derivative order to evaluate.
     * @param {{clampParameter?: boolean}} [options={}] Evaluation options.
     * @returns {number[][]} Derivative vectors from order `0` through `derivativeOrder`.
     */
    static evaluateDerivatives(curve, parameter, derivativeOrder = 2, options = {}) {
        const boundaryParameter = parameter
        parameter = BsplineCurve.#normalizeTransferredBsplineCurveParameter(curve, parameter)
        if (curve?.type !== 'bspline_curve') {
            return [[0, 0, 0]]
        }

        const adaptorBounds = options?.adaptorBounds
        if (Array.isArray(adaptorBounds) && adaptorBounds.length >= 2 && adaptorBounds.includes(boundaryParameter)) {
            const localDerivatives = BsplineCurve.evaluateLocalDerivatives(curve, parameter, derivativeOrder, {
                clampParameter: false,
                adaptorBounds,
                adaptorBoundaryParameter: boundaryParameter
            })
            if (localDerivatives) {
                return localDerivatives
            }
        }

        const cachedDerivatives = BsplineCurve.#evaluateBsplineCurveCachedDerivatives(curve, parameter, derivativeOrder, options)
        if (cachedDerivatives) {
            return cachedDerivatives
        }

        const controlPointCount = curve.controlPoints.length
        const degree = Math.max(0, Math.min(curve.degree, curve.periodic === true ? controlPointCount : controlPointCount - 1))
        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, degree, 3))
        const domainStart = curve.domain?.[0] ?? 0
        const domainEnd = curve.domain?.[1] ?? domainStart
        const evaluatedParameter = options?.clampParameter === false ? parameter : Math.min(Math.max(parameter, domainStart), domainEnd)
        if (evaluatedParameter === domainStart || evaluatedParameter === domainEnd) {
            const localDerivatives = BsplineCurve.evaluateLocalDerivatives(curve, evaluatedParameter, derivativeOrder)
            if (localDerivatives) {
                return localDerivatives
            }
        }
        const span = GeometryMath.findBsplineSpan(
            curve.knotVector,
            BsplineCurve.#resolveBsplineCurveLastSpan(curve, degree, controlPointCount),
            degree,
            evaluatedParameter
        )
        const basisDerivatives = BsplineBasis.evaluateBasisFunctionDerivatives(curve.knotVector, span, evaluatedParameter, degree, maxDerivativeOrder)

        if (!curve.weights) {
            return Array.from({ length: maxDerivativeOrder + 1 }, (unusedValue, order) => {
                const derivative = [0, 0, 0]
                for (let basisIndex = 0; basisIndex <= degree; basisIndex += 1) {
                    const controlPointIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, span - degree + basisIndex, controlPointCount)
                    const controlPoint = curve.controlPoints[controlPointIndex]
                    const basis = basisDerivatives[order][basisIndex]
                    derivative[0] += basis * controlPoint[0]
                    derivative[1] += basis * controlPoint[1]
                    derivative[2] += basis * controlPoint[2]
                }
                return derivative
            })
        }

        const weightedDerivatives = Array.from({ length: maxDerivativeOrder + 1 }, () => [0, 0, 0, 0])
        for (let order = 0; order <= maxDerivativeOrder; order += 1) {
            for (let basisIndex = 0; basisIndex <= degree; basisIndex += 1) {
                const controlPointIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, span - degree + basisIndex, controlPointCount)
                const controlPoint = curve.controlPoints[controlPointIndex]
                const weight = curve.weights[controlPointIndex] ?? 1
                const basis = basisDerivatives[order][basisIndex]
                weightedDerivatives[order][0] += basis * controlPoint[0] * weight
                weightedDerivatives[order][1] += basis * controlPoint[1] * weight
                weightedDerivatives[order][2] += basis * controlPoint[2] * weight
                weightedDerivatives[order][3] += basis * weight
            }
        }

        const derivatives = Array.from({ length: maxDerivativeOrder + 1 }, () => [0, 0, 0])
        const denominator = Math.abs(weightedDerivatives[0][3]) > 1e-9 ? weightedDerivatives[0][3] : 1
        derivatives[0] = weightedDerivatives[0].slice(0, 3).map((value) => value / denominator)

        if (maxDerivativeOrder >= 1) {
            derivatives[1] = weightedDerivatives[1]
                .slice(0, 3)
                .map((value, axis) => (value - weightedDerivatives[1][3] * derivatives[0][axis]) / denominator)
        }

        if (maxDerivativeOrder >= 2) {
            derivatives[2] = weightedDerivatives[2]
                .slice(0, 3)
                .map(
                    (value, axis) =>
                        (value - 2 * weightedDerivatives[1][3] * derivatives[1][axis] - weightedDerivatives[2][3] * derivatives[0][axis]) /
                        denominator
                )
        }

        if (maxDerivativeOrder >= 3) {
            derivatives[3] = weightedDerivatives[3]
                .slice(0, 3)
                .map(
                    (value, axis) =>
                        (value -
                            3 * weightedDerivatives[1][3] * derivatives[2][axis] -
                            3 * weightedDerivatives[2][3] * derivatives[1][axis] -
                            weightedDerivatives[3][3] * derivatives[0][axis]) /
                        denominator
                )
        }

        return derivatives
    }

    /**
     * Reuses the point from second-order evaluation when it equals the nonrational adaptor position exactly.
     * B-spline curve span cache uses the same normalized parameter and Horner point recurrence for
     * both methods. Keep local trim endpoints, clamped natural endpoints and rational
     * weight conversion on separate paths.
     * @param {object} curve Non-rational B-spline descriptor.
     * @param {number} parameter Requested parameter before periodic normalization.
     * @param {object} [options={}] Adaptor bounds used by the derivative evaluator.
     * @returns {number[][]|null} Independently owned position and first two derivatives vectors, or no eligible cache path.
     */
    static evaluateCachedInteriorDerivatives(curve, parameter, options = {}) {
        if (curve?.type !== 'bspline_curve' || curve.weights) {
            return null
        }
        if (Array.isArray(options.adaptorBounds) && options.adaptorBounds.length >= 2 && options.adaptorBounds.includes(parameter)) {
            return null
        }
        parameter = BsplineCurve.#normalizeTransferredBsplineCurveParameter(curve, parameter)
        const first = curve.domain?.[0] ?? 0
        const last = curve.domain?.[1] ?? first
        if (!(parameter > first && parameter < last)) {
            return null
        }
        return BsplineCurve.#evaluateBsplineCurveCachedDerivatives(curve, parameter, 2, options)
    }

    /**
     * Prepares the nonperiodic 3D curve evaluator or 2D curve evaluator polynomial evaluator for a private spline.
     * Use one-sided derivatives at exact trim endpoints. Other queries may reuse the polynomial.
     * @param {object} curve Projection-owned B-spline in working coordinates.
     * @param {number[]} [bounds=curve.domain] Adaptor trim, including any geometric analysis extension.
     * @param {{span:number|null}|null} [cache] Caller-owned span shared with point evaluation. Omit for a fresh state or pass null for an independent span lookup at each station.
     * @returns {(function(number, number): number[][]|null)|null} Interior derivative evaluator, or null for ordinary dispatch.
     */
    static createInteriorDerivativeAdaptor(curve, bounds = curve.domain, cache = { span: null }) {
        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        if (curve.periodic || curve.parameterPeriodic || flags.curveCache || flags.isoCache) {
            return null
        }
        const count = curve.controlPoints.length
        const degree = Math.min(curve.degree, count - 1)
        const [first, last] = bounds
        if (!(degree > 0 && curve.knotVector.length >= 2 * degree + 2)) {
            return null
        }
        let previous = null
        let entry = null
        /**
         * Reads derivatives in the selected span and evaluates trim endpoints locally.
         * @param {number} parameter Parameter in the curve basis.
         * @param {number} order Highest derivative order required by the caller.
         * @returns {number[][]|null} Independently owned derivatives, or null for ordinary evaluation.
         */
        return (parameter, order) => {
            if (!(parameter > first && parameter < last)) {
                return null
            }
            const span = cache
                ? resolveAdaptorCacheSpan(curve, parameter, cache, degree)
                : BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, degree, parameter)
            if (span === null) {
                return null
            }
            if (previous !== span || !entry) {
                entry = BsplineCurveSpanEntries.resolve(curve, span, degree, count)
                previous = span
            }
            return entry && BsplineCurveSpanEntries.evaluatePreparedDerivatives(entry, parameter, order, flags, span)
        }
    }

    /**
     * Evaluates one B-spline curve through the local knot-span Boehm knot-span reduction path.
     *
     * Curve adaptors use this branch at exact trim boundaries, where the cache intentionally
     * delegates to local curve derivatives so the boundary side of a repeated knot is selected
     * explicitly. The same operation is also a robust fallback if the cache span cannot be built.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Curve parameter.
     * @param {number} [derivativeOrder=2] Highest derivative order to evaluate.
     * @param {{clampParameter?: boolean, adaptorBounds?: number[], adaptorBoundaryParameter?:number}} [options={}] Local evaluation options.
     * @returns {number[][]|null} Local derivative vectors, or `null` when unavailable.
     * @internal
     */
    static evaluateLocalDerivatives(curve, parameter, derivativeOrder = 2, options = {}) {
        const boundaryParameter = options.adaptorBoundaryParameter ?? parameter
        parameter = BsplineCurve.#normalizeTransferredBsplineCurveParameter(curve, parameter)
        const controlPointCount = curve.controlPoints?.length ?? 0
        const degree = Math.max(0, Math.min(curve.degree, curve.periodic === true ? controlPointCount : controlPointCount - 1))
        if (degree <= 0 || !Array.isArray(curve.knotVector) || curve.knotVector.length < 2 * degree + 2) {
            return null
        }

        const domainStart = curve.domain?.[0] ?? curve.knotVector[degree] ?? 0
        const domainEnd = curve.domain?.[1] ?? curve.knotVector[curve.knotVector.length - degree - 1] ?? domainStart
        let evaluatedParameter = options?.clampParameter === false ? parameter : Math.min(Math.max(parameter, domainStart), domainEnd)
        const boundaryState = BsplineAdaptorBoundary.resolveBsplineAdaptorBoundaryState(curve, evaluatedParameter, options?.adaptorBounds, boundaryParameter)
        if (boundaryState) {
            evaluatedParameter = boundaryState.parameter
        }
        const span = boundaryState?.span ?? BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, degree, evaluatedParameter)
        if (span === null) {
            return null
        }

        const controlPointStart = span - degree
        if (controlPointStart < 0) {
            return null
        }

        const localKnots = BsplineSurfacePolynomial.buildCacheKnots(curve.knotVector, span, degree)
        return BsplineSpanDerivatives.evaluateCurveSpanDerivatives(curve, degree, evaluatedParameter, controlPointStart, localKnots, derivativeOrder)
    }

    /**
     * Evaluates the B-spline tangent directly. The corrected knot interval can differ from
     * the adaptor's cached interval immediately below a repeated knot.
     * @param {object} curve Transferred B-spline basis curve.
     * @param {number} parameter Raw surface basis parameter.
     * @returns {number[][]} Independently owned position and tangent.
     */
    static evaluateFirstDerivative(curve, parameter) {
        const state = BsplineCurve.prepareEvaluation(curve, parameter, { clampParameter: false }, parameter, true)
        return BsplineSpanDerivatives.evaluateCurveSpanDerivatives(curve, curve.degree, state.evaluatedParameter, state.controlPointStart, state.localKnots, 1)
    }

    /**
     * Prepares cached point evaluation after an internal producer proves a private nonperiodic curve.
     * Ordinary points retain their original complete endpoint/normalization path.
     * @param {object} curve Private B-spline support.
     * @param {{span: number|null}|null} [adaptorCache=null] Optional span shared by point evaluation and the same adaptor’s derivatives.
     * @returns {(function(number): number[]|null)|null} Interior evaluator, or no eligible cache path.
     */
    static createInteriorEvaluator(curve, adaptorCache = null) {
        return createPrivateCurveCacheEvaluator(curve, BsplineCurveSpanEntries.resolve, BsplineCurveSpanEntries.evaluatePoint, adaptorCache)
    }

    /**
     * Evaluates the grid block's retained cache at its independent local parameter.
     * Coefficient cache construction locates cacheParameter again; it must not be replaced by
     * the grid's separately located span, particularly after periodic adjustment.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {unknown} cacheParameter Cache parameter used by the operation.
     * @param {number} localParameter Local parameter used by the operation.
     * @param {unknown} pointParameter Point parameter used by the operation.
     * @returns {number[]|null} B-spline curve cached grid point, or null when unavailable.
     */
    static evaluateCachedGridPoint(curve, cacheParameter, localParameter, pointParameter) {
        return BsplineCurve.#evaluateBsplineCurveCachedPoint(curve, cacheParameter, null, true, localParameter, pointParameter)
    }

    /**
     * Evaluates one already-selected curve cache span at the actual parameter.
     * @param {object} curve Polynomial B-spline descriptor.
     * @param {number} parameter Curve parameter.
     * @param {number[]} bounds Adaptor parameter bounds.
     * @param {number} span Retained flat-knot span.
     * @returns {number[]|null} Cached point or null when unsupported.
     */
    static evaluateCachedSpanPoint(curve, parameter, bounds, span) {
        if (span !== null && Array.isArray(bounds)) {
            const entry = BsplineCurveSpanEntries.selectedEntry(curve, span)
            if (entry !== null) {
                return BsplineCurveSpanEntries.evaluatePointAtParameter(entry, parameter)
            }
        }
        return BsplineCurve.#evaluateBsplineCurveCachedPoint(curve, parameter, bounds, false, null, null, null, span)
    }

    /**
     * Applies curve span cache parameters periodic normalization to a STEP curve whose clamped storage is retained.
     * STEP B-spline curve construction forces periodic conversion for a declared, geometrically closed curve.
     * Exact domain endpoints are retained; extrapolated parameters wrap before span evaluation.
     *
     * @param {object} curve Transferred B-spline descriptor.
     * @param {number} parameter Source parameter.
     * @returns {number} Periodic parameter.
     */
    static #normalizeTransferredBsplineCurveParameter(curve, parameter) {
        if (curve?.parameterPeriodic !== true && curve?.periodic !== true) {
            return parameter
        }
        // A trimmed adaptor can span several periods. Its bounds must not replace
        // the basis period retained by curve span cache parameters for a true periodic iso.
        const [first, last] =
            curve.periodicDomain ??
            (curve.periodic === true
                ? [curve.knotVector[curve.degree], curve.knotVector[curve.knotVector.length - curve.degree - 1]]
                : curve.domain)
        const period = last - first
        if (!(period > 0) || !Number.isFinite(parameter)) {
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
     * Resolves the final evaluable span of one expanded curve knot sequence.
     *
     * Periodic curves keep their principal pole array and extend only the flat-knot sequence.
     * Their final principal span can therefore address one unwrapped pole beyond the array end.
     * Control point count also permits a periodic curve degree equal to its pole count.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} degree Normalized curve degree.
     * @param {number} controlPointCount Curve pole count.
     * @returns {number} Final evaluable flat-knot span.
     * @private
     */
    static #resolveBsplineCurveLastSpan(curve, degree, controlPointCount) {
        return curve?.periodic === true ? curve.knotVector.length - degree - 2 : controlPointCount - 1
    }

    /**
     * Evaluates a clamped non-periodic B-spline endpoint with Cartesian or rational arithmetic.
     *
     * The generic de Boor blend is algebraically equivalent at a clamped end but can miss the pole by
     * one ulp when it evaluates an `alpha === 1` interpolation. Polynomial spans retain the exact
     * endpoint pole. Rational spans instead run B-spline evaluation before dividing their weighted point.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Requested curve parameter.
     * @param {number} degree Normalized curve degree.
     * @param {number} domainStart Curve domain start.
     * @param {number} domainEnd Curve domain end.
     * @returns {number[]|null} Exact endpoint pole, or `null` away from a clamped endpoint.
     * @private
     */
    static #resolveClampedBsplineCurveEndpointPole(curve, parameter, degree, domainStart, domainEnd) {
        if (curve?.periodic === true || !Array.isArray(curve?.knotVector) || !Array.isArray(curve?.controlPoints)) {
            return null
        }

        const knots = curve.knotVector
        const firstKnot = knots[0]
        const lastKnot = knots[knots.length - 1]
        // The first and last degree + 1 flat knots, clipped to the vector like slice().
        const clampedCount = Math.min(degree + 1, knots.length)
        let startsClamped = true
        let endsClamped = true
        for (let index = 0; index < clampedCount; index += 1) {
            startsClamped &&= knots[index] === firstKnot
            endsClamped &&= knots[knots.length - clampedCount + index] === lastKnot
        }
        if (parameter <= domainStart && domainStart === firstKnot && startsClamped) {
            return BsplineSpanDerivatives.shouldUseRationalBsplineCurveCache(curve, 0, degree)
                ? BsplineCurve.evaluateParametricPosition(curve, parameter)
                : (curve.controlPoints[0]?.slice() ?? null)
        }
        if (parameter >= domainEnd && domainEnd === lastKnot && endsClamped) {
            const start = curve.controlPoints.length - degree - 1
            return BsplineSpanDerivatives.shouldUseRationalBsplineCurveCache(curve, start, degree)
                ? BsplineCurve.evaluateParametricPosition(curve, parameter)
                : (curve.controlPoints[curve.controlPoints.length - 1]?.slice() ?? null)
        }
        return null
    }

    /**
     * Reduces the active B-spline poles to a Cartesian point.
     * @param {import('./types.mjs').PointCurve} curve Descriptor with expanded knots and optional pole weights.
     * @param {number} parameter Requested curve parameter in the basis units.
     * @param {{clampParameter?: boolean, locateParameter?: boolean, adaptorBounds?: number[]}} options Trim and span selection.
     * @param {number|null} flatSpan Prelocated flat-knot span, or null to locate the parameter here.
     * @returns {number[]} Independent point in the curve's coordinate system.
     */
    static #evaluatePosition(curve, parameter, options, flatSpan) {
        const boundaryParameter = parameter
        const controlPointCount = curve.controlPoints?.length ?? 0
        const degree = Math.max(0, Math.min(Number(curve.degree) || 0, curve.periodic === true ? controlPointCount : controlPointCount - 1))
        if (degree === 0) {
            const point = curve.controlPoints?.[0] ?? [0, 0, 0]
            return point.length === 3 ? point.slice() : [point[0] / point[3], point[1] / point[3], point[2] / point[3]]
        }

        BsplineCurve.#locateEvaluation(curve, parameter, options, boundaryParameter, true, flatSpan, controlPointCount, degree)
        const evaluatedParameter = BsplineCurve.#located[0]
        const span = BsplineCurve.#locatedSpan
        const controlPointStart = span - degree
        const dimension = BsplineSpanDerivatives.shouldUseRationalBsplineCurveCache(curve, controlPointStart, degree) ? 4 : 3
        if (curve.periodic !== true && controlPointStart >= 0 && controlPointStart + degree < controlPointCount) {
            if (degree === 3 && dimension === 3) {
                const point = BsplineCurve.#cubicPoint
                writeCartesianCubic(curve.controlPoints, controlPointStart, curve.knotVector, BsplineCurve.#located, 0, point, 0)
                return [point[0], point[1], point[2]]
            }
            if ((degree === 1 || degree === 2) && controlPointStart + 1 + degree * 2 <= curve.knotVector.length) {
                return evaluateLowDegreePoint(curve, controlPointStart, degree, dimension === 4, evaluatedParameter)
            }
        }
        return BsplineCurve.#reducePosition(curve, degree, controlPointStart, controlPointCount, dimension, evaluatedParameter)
    }

    /**
     * Copies and reduces poles for wrapped intervals and arbitrary degrees in B-spline evaluation order.
     * @param {import('./types.mjs').PointCurve} curve Source curve descriptor.
     * @param {number} degree Effective degree.
     * @param {number} controlPointStart First unwrapped active pole.
     * @param {number} controlPointCount Number of physical poles.
     * @param {number} dimension Three Cartesian or four homogeneous components.
     * @param {number} evaluatedParameter Parameter in the active knot interval.
     * @returns {number[]} Independent Cartesian coordinates.
     */
    static #reducePosition(curve, degree, controlPointStart, controlPointCount, dimension, evaluatedParameter) {
        // Spline evaluation setup copies the 2 * degree knots starting at span - degree + 1. The input
        // is read-only throughout reduction, so index that window in place. Preserve slice semantics
        // for a supplied span that straddles either end of the expanded knot vector.
        const firstKnot = controlPointStart + 1
        const endKnot = firstKnot + 2 * degree
        const complete = firstKnot >= 0 && endKnot <= curve.knotVector.length
        const localKnots = complete ? curve.knotVector : curve.knotVector.slice(firstKnot, endKnot)
        const offset = complete ? firstKnot : 0
        const localPoles = BsplineSurfacePolynomial.ensureScratch(BsplineCurve.#localPoles, (degree + 1) * dimension)
        for (let pointIndex = 0; pointIndex <= degree; pointIndex += 1) {
            const controlPointIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, controlPointStart + pointIndex, controlPointCount)
            const controlPoint = curve.controlPoints[controlPointIndex]
            const poleOffset = pointIndex * dimension
            // The weight and depth are the values of `?? 1` and `?? 0`. Testing for a number first keeps a
            // double loaded from a holey array (one filled after `new Array(n)`) raw: the nullish test alone
            // compares the loaded hole-or-double with undefined and boxes every double.
            if (dimension === 4) {
                const storedWeight = curve.weights?.[controlPointIndex]
                const weight = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                localPoles[poleOffset] = controlPoint[0] * weight
                localPoles[poleOffset + 1] = controlPoint[1] * weight
                const depth = controlPoint[2]
                localPoles[poleOffset + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) * weight
                localPoles[poleOffset + 3] = weight
            } else {
                // Add positive zero when loading unweighted coordinates to normalize signed zero.
                localPoles[poleOffset] = controlPoint[0] + 0
                localPoles[poleOffset + 1] = controlPoint[1] + 0
                const depth = controlPoint[2]
                localPoles[poleOffset + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) + 0
            }
        }

        let remainingPoleCount = degree + 1
        for (let step = -1; step < degree - 1; step += 1) {
            remainingPoleCount -= 1
            let upperKnotIndex = offset + degree - 1
            let lowerKnotIndex = offset + step
            for (let poleIndex = 0; poleIndex < remainingPoleCount; poleIndex += 1) {
                upperKnotIndex += 1
                lowerKnotIndex += 1
                const denominator = localKnots[upperKnotIndex] - localKnots[lowerKnotIndex]
                const firstScale = denominator === 0 ? 0 : (localKnots[upperKnotIndex] - evaluatedParameter) / denominator
                const secondScale = 1 - firstScale
                const poleOffset = poleIndex * dimension
                const nextPoleOffset = poleOffset + dimension
                // B-spline evaluation specializes its Cartesian and homogeneous cases.
                // Keep each multiply followed by its independent addition.
                localPoles[poleOffset] *= firstScale
                localPoles[poleOffset] += secondScale * localPoles[nextPoleOffset]
                localPoles[poleOffset + 1] *= firstScale
                localPoles[poleOffset + 1] += secondScale * localPoles[nextPoleOffset + 1]
                localPoles[poleOffset + 2] *= firstScale
                localPoles[poleOffset + 2] += secondScale * localPoles[nextPoleOffset + 2]
                if (dimension === 4) {
                    localPoles[poleOffset + 3] *= firstScale
                    localPoles[poleOffset + 3] += secondScale * localPoles[nextPoleOffset + 3]
                }
            }
        }

        // B-spline curve point evaluation reads the first reduced pole directly. Divide once per coordinate
        // after the last blend. Even very small positive weights keep their actual magnitude.
        if (dimension === 4) {
            const weight = localPoles[3]
            return [localPoles[0] / weight, localPoles[1] / weight, localPoles[2] / weight]
        }
        return [localPoles[0], localPoles[1], localPoles[2]]
    }

    /**
     * Applies cached curve polynomial evaluation without building a derivative tuple.
     * Evaluate local trim endpoints on the selected side of the knot. Each result owns its XYZ.
     * Homogeneous division consumes only the newly evaluated private coefficient result.
     * An optional identity scopes prepared spans to the adaptor that owns them.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `knotVector`, `domain`, `controlPoints`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number[]|null} adaptorBounds Original trim bounds, or null for a grid or unrestricted query.
     * @param {boolean} [gridEvaluation=false] Whether surface grid evaluation supplies the local coordinate and controls periodic normalization.
     * @param {number|null} [gridLocalParameter=null] Precomputed grid coordinate in the active polynomial interval.
     * @param {number|null} [gridTraceParameter=null] Original grid parameter to report when tracing.
     * @param {object|null} [cacheIdentity=null] Independent adaptor lifetime, or null to use the curve's cache identity.
     * @param {number|null} [computedSpan=null] Flat-knot interval already selected by the adaptor.
     * @param {{span: number|null}|null} [adaptorCache=null] Mutable span selection state for a retained adaptor.
     * @param {number[]|Float64Array|null} [out=null] Optional destination for an unobserved UV or XYZ result.
     * @param {number} [offset=0] First coordinate to write inside the destination.
     * @param {number} [components=2] 2 to write UV, 3 to write XYZ; an XYZ write needs a three- or four-component span entry.
     * @returns {number[]|Float64Array|null} B-spline curve cached point, the filled destination, or null when unavailable.
     */
    static #evaluateBsplineCurveCachedPoint(
        curve,
        parameter,
        adaptorBounds,
        gridEvaluation = false,
        gridLocalParameter = null,
        gridTraceParameter = null,
        cacheIdentity = null,
        computedSpan = null,
        adaptorCache = null,
        out = null,
        offset = 0,
        components = 2
    ) {
        if (curve?.type !== 'bspline_curve') {
            return null
        }
        parameter = gridEvaluation
            ? BsplineAdaptorBoundary.normalizeBsplineCurveLocalParameter(curve, parameter)
            : BsplineCurve.#normalizeTransferredBsplineCurveParameter(curve, parameter)
        const count = curve.controlPoints?.length ?? 0
        const degree = Math.max(0, Math.min(curve.degree, curve.periodic === true ? count : count - 1))
        if (degree <= 0 || !Array.isArray(curve.knotVector) || curve.knotVector.length < 2 * degree + 2) {
            return null
        }
        if (!gridEvaluation && !Array.isArray(adaptorBounds)) {
            const first = curve.domain?.[0] ?? curve.knotVector[degree] ?? 0
            const last = curve.domain?.[1] ?? curve.knotVector[curve.knotVector.length - degree - 1] ?? first
            if (parameter === first || parameter === last) {
                return null
            }
        }
        const span =
            computedSpan ??
            (adaptorCache
                ? resolveAdaptorCacheSpan(curve, parameter, adaptorCache, degree)
                : BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, degree, parameter))
        if (span === null) {
            return null
        }
        const entry = BsplineCurveSpanEntries.resolve(curve, span, degree, count, cacheIdentity)
        if (!entry) {
            return null
        }
        const traceFlags = BsplineEvaluationTrace.resolveTraceFlags()
        if (traceFlags.curveCache || traceFlags.isoCache) {
            const localParameter = gridLocalParameter ?? (parameter - entry.spanStart) / entry.spanLength
            const traceParameter = gridTraceParameter ?? parameter
            return BsplineEvaluationTrace.evaluateTracedCurveCachePoint(entry, localParameter, traceParameter, span, traceFlags)
        }
        // A grid coordinate is used as supplied. Otherwise the span entry derives the local coordinate
        // from the curve parameter itself, so no computed double crosses a call or a nullable join.
        if (gridLocalParameter !== null && gridLocalParameter !== undefined) {
            if (out !== null && components === 2) {
                BsplineCurveSpanEntries.writeUv(entry, gridLocalParameter, out, offset)
                return out
            }
            return BsplineCurveSpanEntries.evaluatePoint(entry, gridLocalParameter)
        }
        if (out !== null) {
            if (components === 2) {
                BsplineCurveSpanEntries.writeUvAtParameter(entry, parameter, out, offset)
                return out
            }
            // The returned point would hold exactly these three coordinates.
            if (entry.dimension === 3 || entry.dimension === 4) {
                BsplineCurveSpanEntries.writePointAtParameter(entry, parameter, out, offset)
                return out
            }
        }
        return BsplineCurveSpanEntries.evaluatePointAtParameter(entry, parameter)
    }

    /**
     * Evaluates a B-spline curve using its cached span polynomial.
     *
     * For points and second derivatives, reuse the polynomial at interior curve
     * parameters and select the local knot span at exact trim boundaries.
     * Roundoff from this choice can change individual samples selected by
     * the tangential deflection test.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} parameter Curve parameter.
     * @param {number} [derivativeOrder=2] Highest derivative order to evaluate.
     * @param {{clampParameter?: boolean}} [options={}] Evaluation options.
     * @returns {number[][]|null} Cached derivative vectors, or `null` when fallback evaluation is required.
     * @private
     */
    static #evaluateBsplineCurveCachedDerivatives(curve, parameter, derivativeOrder = 2, options = {}) {
        const controlPointCount = curve.controlPoints?.length ?? 0
        const degree = Math.max(0, Math.min(curve.degree, curve.periodic === true ? controlPointCount : controlPointCount - 1))
        if (degree <= 0 || !Array.isArray(curve.knotVector) || curve.knotVector.length < 2 * degree + 2) {
            return null
        }

        const domainStart = curve.domain?.[0] ?? curve.knotVector[degree] ?? 0
        const domainEnd = curve.domain?.[1] ?? curve.knotVector[curve.knotVector.length - degree - 1] ?? domainStart
        const evaluatedParameter = options?.clampParameter === false ? parameter : Math.min(Math.max(parameter, domainStart), domainEnd)
        // Use local derivatives at the adaptor's exact trim endpoints. After
        // extending the adaptor for projection, the basis curve's natural endpoints
        // are interior parameters and must retain the polynomial-cache evaluator.
        if (!Array.isArray(options?.adaptorBounds) && (evaluatedParameter === domainStart || evaluatedParameter === domainEnd)) {
            return null
        }

        const span =
            options?.computedSpan ??
            (options?.adaptorCache
                ? resolveAdaptorCacheSpan(curve, evaluatedParameter, options.adaptorCache, degree)
                : BsplineSurfacePolynomial.locateCacheSpan(curve.knotVector, degree, evaluatedParameter))
        if (span === null) {
            return null
        }

        const spanEntry = BsplineCurveSpanEntries.resolve(curve, span, degree, controlPointCount)
        if (!spanEntry) {
            return null
        }
        return BsplineCurveSpanEntries.evaluatePreparedDerivatives(spanEntry, evaluatedParameter, derivativeOrder, BsplineEvaluationTrace.resolveTraceFlags(), span)
    }
}


export { StepBsplineGeometry } from './step-bspline-descriptors.mjs'
