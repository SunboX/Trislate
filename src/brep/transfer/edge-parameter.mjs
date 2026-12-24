import { BsplineEvaluationTrace } from '../surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { CurveExtremaRoots } from '../curves/curve-projection.mjs'
import { StepMeshingScope } from './step-meshing-scope.mjs'
import { StepGeometryScope } from '../surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineCurveProjection } from '../surfaces/bspline/projection/curve-projection.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'
import { resolveLinearBsplineCurveExtremum } from '../surfaces/bspline/extrema/extrema-function-set-root.mjs'
import { LongLists } from '../../runtime/data-utils.mjs'

/** Translates STEP edge parameters using curve evaluation and orientation. */
export class StepEdgeParameters {
    static #LINEAR_COINCIDENCE_TOLERANCE = 1e-7
    static #ownedCurveCacheKeys = new WeakMap()

    /**
     * Retains point-to-curve projection's parameter, cached point and distance.
     * Evaluating the returned parameter again can change a closest-isoline tie.
     * The projected point and a fresh curve evaluation may differ in the last few bits.
     * @param {object} curve B-spline geometry in document coordinates.
     * @param {number[]} point Projection target in document coordinates.
     * @param {object} [options={}] Transfer scale and projection precision.
     * @returns {object|null} Projection result before STEP range adjustment.
     */
    static projectGeometricBsplineCurve(curve, point, options = {}) {
        const surfaceProjectionResult = {}
        StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, { ...options, surfaceProjectionResult })
        return Number.isFinite(surfaceProjectionResult.parameter) ? surfaceProjectionResult : null
    }

    /**
     * Projects one STEP edge vertex onto its transferred B-spline curve with the transfer-time arithmetic.
     *
     * STEP edge transfer does not derive the retained edge range with the mesher. It scales the
     * STEP geometry into working units, calls point-to-curve projection, and stores that
     * parameter on the topological edge before any pcurve is generated. The projection uses
     * a knot-span lattice and a combined Brent and Newton root search. Preserving that
     * sequence matters because an algebraically equivalent closest-point Newton solve can settle on a
     * different representable parameter and move every later pcurve interpolation sample.
     *
     * @param {object} curve B-spline curve descriptor in document units.
     * @param {number[]} point STEP edge vertex in document units.
     * @param {{lengthUnitScale?: number, modelPrecision?: number, stepEdgeParameterCache?: Map<string, number>}} [options={}] STEP transfer settings.
     * @returns {number|null} Retained edge parameter, or `null` when no minimum is resolved.
     */
    static projectStepBsplineEdgeParameter(curve, point, options = {}) {
        return StepEdgeParameters.#projectBsplineCurveParameter(curve, point, options, false)
    }

    /**
     * Applies point-to-curve projection on a bounded adaptor without geometric construction-curve range extension.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {unknown} point Point used for this evaluation or geometric test.
     * @param {number} precision precision threshold in the current coordinate space.
     * @returns {{}|null} Bounded B-spline adaptor, or null when unavailable.
     */
    static projectBoundedBsplineAdaptor(curve, point, precision) {
        const surfaceProjectionResult = {}
        StepEdgeParameters.#projectBsplineCurveParameter(curve, point, { lengthUnitScale: 1, modelPrecision: precision, surfaceProjectionResult }, true)
        return Number.isFinite(surfaceProjectionResult.parameter) ? surfaceProjectionResult : null
    }

    /**
     * Applies B-spline closure test using its natural endpoint values.
     * Curve start point/curve end point return a pole for a fully clamped knot; otherwise they
     * evaluate the natural endpoint. Periodic curves identify their endpoints.
     * @param {object} curve B-spline in working coordinates.
     * @returns {boolean} Whether computational precision regards it as closed.
     * @internal
     */
    static isBsplineCurveClosed(curve) {
        if (curve.periodic === true) {
            return true
        }
        const knots = curve.knotVector
        const degree = Math.max(0, Math.min(Number(curve.degree) || 0, curve.controlPoints.length - 1))
        const firstKnot = knots[degree]
        const lastKnot = knots[knots.length - degree - 1]
        const firstPoint =
            knots[0] === firstKnot ? curve.controlPoints[0] : BsplineCurve.evaluateParametricPosition(curve, firstKnot, { clampParameter: false })
        const lastPoint =
            knots[knots.length - 1] === lastKnot
                ? curve.controlPoints[curve.controlPoints.length - 1]
                : BsplineCurve.evaluateParametricPosition(curve, lastKnot, { clampParameter: false })
        const x = firstPoint[0] - lastPoint[0]
        const y = firstPoint[1] - lastPoint[1]
        const z = firstPoint[2] - lastPoint[2]
        return x * x + y * y + z * z <= Number.EPSILON
    }

    /**
     * Computes B-spline parameter resolution's conservative derivative bound.
     *
     * @param {object} curve B-spline curve in working units.
     * @returns {number} Maximum L1 derivative bound.
     * @internal
     */
    static resolveBsplineCurveMaximumDerivativeBound(curve) {
        const controlPoints = curve.controlPoints ?? []
        const flatKnots = curve.knotVector ?? []
        const weights = Array.isArray(curve.weights) ? curve.weights : null
        const degree = Math.max(Number(curve.degree) || 0, 0)
        let maximumDerivative = 0

        if (!weights) {
            for (let poleIndex = 1; poleIndex < controlPoints.length; poleIndex += 1) {
                const denominator = flatKnots[poleIndex + degree] - flatKnots[poleIndex]
                if (denominator === 0) {
                    continue
                }
                const current = controlPoints[poleIndex]
                const previous = controlPoints[poleIndex - 1]
                const inverseSpan = 1 / denominator
                const value =
                    (Math.abs(current[0] - previous[0]) + Math.abs(current[1] - previous[1]) + Math.abs(current[2] - previous[2])) * inverseSpan
                maximumDerivative = Math.max(maximumDerivative, value)
            }
            return maximumDerivative * degree
        }

        const minimumWeight = LongLists.minimum(weights)
        const degreePlusOne = degree + 1
        const doubleDegreePlusOne = degree * 2 + 1
        for (let poleIndex = 1; poleIndex < controlPoints.length; poleIndex += 1) {
            const denominator = flatKnots[poleIndex + degree] - flatKnots[poleIndex]
            if (denominator === 0) {
                continue
            }
            const current = controlPoints[poleIndex]
            const previous = controlPoints[poleIndex - 1]
            const currentWeight = weights[poleIndex]
            const previousWeight = weights[poleIndex - 1]
            const inverseSpan = 1 / denominator
            const lower = Math.max(poleIndex - degreePlusOne, 0)
            const upper = Math.min(doubleDegreePlusOne + poleIndex, controlPoints.length)
            for (let comparisonIndex = lower; comparisonIndex < upper; comparisonIndex += 1) {
                const comparison = controlPoints[comparisonIndex]
                let value = 0
                for (let axis = 0; axis < 3; axis += 1) {
                    value += Math.abs((comparison[axis] - current[axis]) * currentWeight - (comparison[axis] - previous[axis]) * previousWeight)
                }
                maximumDerivative = Math.max(maximumDerivative, value * inverseSpan)
            }
        }
        return (maximumDerivative / Math.max(minimumWeight, Number.MIN_VALUE)) * degree
    }

    /**
     * Shares the extrema walk while retaining the distinct geometric construction and adaptor entry contracts.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `degree`, `controlPoints`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {object} options Optional overrides for this operation with `modelPrecision`, `surfaceProjectionResult`, `lengthUnitScale`.
     * @param {boolean} boundedAdaptor Whether to bounded adaptor.
     * @returns {number|null} B-spline curve parameter, or null when unavailable.
     */
    static #projectBsplineCurveParameter(curve, point, options, boundedAdaptor) {
        if (curve?.type !== 'bspline_curve' || !Array.isArray(point) || point.length < 3) {
            return null
        }

        const projectionResult = options.surfaceProjectionResult
        const cache = projectionResult ? null : StepEdgeParameters.#resolveStepEdgeParameterCache(options)
        const transfer = !projectionResult && StepEdgeParameters.#resolvePrivateStepVertexTransfer(curve, point, options)
        let cacheKey = null
        if (cache) {
            cacheKey = transfer
                ? (transfer.key ??= [StepEdgeParameters.#buildStepEdgeCurveCacheKey(curve), transfer.vertexKey].join('|'))
                : StepEdgeParameters.#buildStepEdgeParameterCacheKey(curve, point, options)
            // One lookup answers a hit. has() runs only for a missing entry or a retained undefined,
            // so a caller-supplied entry keeps precedence exactly as with has() followed by get().
            const cached = cache.get(cacheKey)
            if (cached !== undefined || cache.has(cacheKey)) {
                return cached
            }
        }
        if (transfer?.parameter !== undefined) {
            cache?.set(cacheKey, transfer.parameter)
            return transfer.parameter
        }
        return StepEdgeParameters.#solveBsplineCurveParameter(
            curve,
            point,
            options,
            boundedAdaptor,
            projectionResult,
            cache,
            cacheKey,
            transfer
        )
    }

    /**
     * Runs point-to-curve projection for a vertex whose parameter is not cached yet.
     *
     * Kept apart from the cache lookup: the extrema callbacks below capture solver locals, and a
     * function with captured locals allocates its context on every entry, including cache hits.
     * @param {object} curve B-spline curve descriptor in document units.
     * @param {number[]} point Projection target in document units.
     * @param {object} options Transfer scale and projection precision.
     * @param {boolean} boundedAdaptor Whether the bounded adaptor contract applies without range extension.
     * @param {object|undefined} projectionResult Caller record receiving the raw projection, if requested.
     * @param {Map<string, number>|null} cache Settings-owned parameter cache, or null.
     * @param {string|null} cacheKey Exact key of this vertex in `cache`, or null without a cache.
     * @param {{parameter?: number}|null|false} transfer Private STEP vertex record receiving the result, if any.
     * @returns {number|null} Retained edge parameter, or null when no minimum is resolved.
     */
    static #solveBsplineCurveParameter(curve, point, options, boundedAdaptor, projectionResult, cache, cacheKey, transfer) {
        const scale = Math.max(Math.abs(Number(options?.lengthUnitScale) || 1), 1e-12)
        const workingCurve = {
            ...curve,
            controlPoints: curve.controlPoints.map((controlPoint) => controlPoint.map((component) => component * scale))
        }
        const workingPoint = point.map((component) => component * scale)
        const domainStart = Number(curve.domain?.[0])
        const domainEnd = Number(curve.domain?.[1])
        if (!Number.isFinite(domainStart) || !Number.isFinite(domainEnd) || domainEnd <= domainStart) {
            return null
        }

        // Point-to-curve projection obtains both adaptor endpoints with point evaluation.
        const firstPoint = BsplineCurve.evaluateAdaptorPoint(workingCurve, domainStart, [domainStart, domainEnd])
        if (StepEdgeParameters.#computedPointDistance(firstPoint, workingPoint) <= StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE) {
            if (projectionResult) {
                Object.assign(projectionResult, {
                    parameter: domainStart,
                    point: firstPoint,
                    distance: StepEdgeParameters.#computedPointDistance(firstPoint, workingPoint)
                })
            }
            if (transfer) {
                transfer.parameter = domainStart
            }
            cache?.set(cacheKey, domainStart)
            return domainStart
        }

        const lastPoint = BsplineCurve.evaluateAdaptorPoint(workingCurve, domainEnd, [domainStart, domainEnd])
        if (StepEdgeParameters.#computedPointDistance(lastPoint, workingPoint) <= StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE) {
            if (projectionResult) {
                Object.assign(projectionResult, {
                    parameter: domainEnd,
                    point: lastPoint,
                    distance: StepEdgeParameters.#computedPointDistance(lastPoint, workingPoint)
                })
            }
            if (transfer) {
                transfer.parameter = domainEnd
            }
            cache?.set(cacheKey, domainEnd)
            return domainEnd
        }

        const maximumDerivative = StepEdgeParameters.resolveBsplineCurveMaximumDerivativeBound(workingCurve)
        if (!Number.isFinite(maximumDerivative) || maximumDerivative <= Number.MIN_VALUE) {
            return null
        }

        const documentPrecision =
            Number.isFinite(Number(options?.modelPrecision)) && Number(options.modelPrecision) > 0
                ? Number(options.modelPrecision)
                : 1e-3 / scale
        const workingPrecision = documentPrecision * scale
        const span = domainEnd - domainStart
        const closed = StepEdgeParameters.isBsplineCurveClosed(workingCurve)
        // Cache the B-spline parameter resolution at unit tolerance, then
        // multiply by the requested precision. Direct division changes the search
        // extension by an ULP and can shift every subsequent Brent/Newton parameter.
        const inverseMaximumDerivative = 1 / maximumDerivative
        const extension = boundedAdaptor || closed ? 0 : Math.min(workingPrecision * inverseMaximumDerivative, span * 0.1)
        const extendedStart = domainStart - extension
        const extendedEnd = domainEnd + extension
        const extendedCurve = {
            ...workingCurve,
            domain: [extendedStart, extendedEnd]
        }
        const parameterTolerance = StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE * inverseMaximumDerivative
        const roots = []
        const sampledRootPoints = new Map()
        if (curve.degree === 1) {
            // Global curve distance search visits each full knot span for degree-one curves. Its
            // first/last extension uses if/else-if, so a single span retains the upper
            // natural knot; the higher-degree distance lattice selects another bracket.
            const extremum = resolveLinearBsplineCurveExtremum(
                workingCurve,
                workingPoint,
                [extendedStart, extendedEnd],
                parameterTolerance,
                ([first, last]) =>
                    CurveExtremaRoots.findRoots(
                        (parameter) => StepEdgeParameters.#evaluateStepBsplineCurveState(extendedCurve, workingPoint, parameter),
                        first,
                        last,
                        2,
                        parameterTolerance
                    ),
                (parameter) => StepEdgeParameters.#evaluateStepBsplineCurveState(extendedCurve, workingPoint, parameter)
            )
            if (extremum) {
                roots.push(extremum.parameter)
            }
        } else {
            const samples = StepEdgeParameters.#buildExtremaBsplineParameterSamples(extendedCurve, workingPoint, domainStart, domainEnd)
            const intervals = StepEdgeParameters.#resolveExtremaSearchOperations(samples)
            for (const interval of intervals) {
                if (Number.isFinite(interval.sampleParameter)) {
                    // Global curve distance search appends a lattice point within linear tolerance
                    // before solving its neighboring interval. Solution insertion then retains
                    // that parameter when a later root lies within mytolu of it.
                    roots.push(interval.sampleParameter)
                    sampledRootPoints.set(interval.sampleParameter, interval.samplePoint)
                    continue
                }
                for (const root of CurveExtremaRoots.findRoots(
                    (parameter) => StepEdgeParameters.#evaluateStepBsplineCurveState(extendedCurve, workingPoint, parameter),
                    interval[0],
                    interval[1],
                    Math.max(Number(curve.degree) || 1, 1) + 1,
                    parameterTolerance
                )) {
                    const state = StepEdgeParameters.#evaluateStepBsplineCurveState(extendedCurve, workingPoint, root)
                    if (state.derivative > 0) {
                        CurveExtremaRoots.appendDistinctRoot(roots, root, parameterTolerance)
                    }
                }
            }
        }

        let bestParameter = null
        let bestPoint = null
        let bestDistanceSquared = Number.POSITIVE_INFINITY
        for (const root of roots) {
            const state = StepEdgeParameters.#evaluateStepBsplineCurveState(extendedCurve, workingPoint, root)
            const projectedPoint = sampledRootPoints.get(root) ?? state.point
            const residual = projectedPoint.map((value, axis) => value - workingPoint[axis])
            const distanceSquared = Vector3.dot(residual, residual)
            if (distanceSquared < bestDistanceSquared) {
                bestDistanceSquared = distanceSquared
                bestParameter = root
                bestPoint = projectedPoint
            }
        }

        const extremaProjection = Number.isFinite(bestParameter)
            ? {
                  parameter: bestParameter,
                  point: bestPoint,
                  residual: 0,
                  distance: bestDistanceSquared
              }
            : null
        // Curve projection always tries its sampled/local B-spline fallback when
        // extrema are absent or outside the requested precision. 3D edge parameter adjustment clamps afterward;
        // dropping that result also loses the transferred vertex-to-curve tolerance.
        const projection = BsplineCurveProjection.resolveGeometricCurveProjection(
            workingCurve,
            workingPoint,
            extremaProjection,
            [extendedStart, extendedEnd],
            workingPrecision
        )
        bestParameter = projection?.parameter ?? null
        if (boundedAdaptor && projection) {
            const distance = StepEdgeParameters.#computedPointDistance(projection.point, workingPoint)
            const firstDistance = StepEdgeParameters.#computedPointDistance(firstPoint, workingPoint)
            const lastDistance = StepEdgeParameters.#computedPointDistance(lastPoint, workingPoint)
            if (!(distance < firstDistance + StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE && distance < lastDistance + StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE)) {
                const first = firstDistance < lastDistance
                bestParameter = first ? domainStart : domainEnd
                projection.point = first ? firstPoint : lastPoint
            }
        }
        if (Number.isFinite(bestParameter)) {
            if (projectionResult) {
                Object.assign(projectionResult, {
                    parameter: bestParameter,
                    point: projection.point,
                    distance: StepEdgeParameters.#computedPointDistance(projection.point, workingPoint)
                })
            }
            const retainedParameter = StepEdgeParameters.#updateOpenBoundedCurveParameter(bestParameter, domainStart, domainEnd, closed)
            if (transfer) {
                transfer.parameter = retainedParameter
            }
            cache?.set(cacheKey, retainedParameter)
            return retainedParameter
        }
        return null
    }

    /**
     * Resolves or creates the shared transfer-parameter cache on one meshing settings object.
     *
     * @param {object|null} options Meshing settings or projection options.
     * @returns {Map<string, number>|null} Mutable cache, or `null` for immutable/frozen options.
     * @private
     */
    static #resolveStepEdgeParameterCache(options) {
        if (!options || typeof options !== 'object') {
            return null
        }
        if (options.stepEdgeParameterCache instanceof Map) {
            return options.stepEdgeParameterCache
        }
        if (!Object.isExtensible(options)) {
            return null
        }
        options.stepEdgeParameterCache = new Map()
        return options.stepEdgeParameterCache
    }

    /**
     * Reuses the bound STEP vertex parameter across the topology, tolerance and meshing consumers
     * of a private transferred curve. STEP edge transfer binds its nondegenerate edge
     * once, while JS consumers can carry independent settings maps. Preserve their full keys and
     * give their entries precedence. Only a result computed here may populate the shared record.
     * @param {object} curve Source B-spline in document coordinates.
     * @param {number[]} point Current topological endpoint, possibly replaced by healing.
     * @param {object} options Transfer units and precision.
     * @returns {{vertexKey: string, key?: string, parameter?: number}|null} Exact private transfer record.
     */
    static #resolvePrivateStepVertexTransfer(curve, point, options) {
        const state = StepMeshingScope.getPrivateStepGeometryState(curve)
        if (!state || point.length !== 3) {
            return null
        }
        const flags = BsplineEvaluationTrace.resolveTraceFlags()
        if (flags.curveCache || flags.isoCache) {
            return null
        }
        // Indexed reads of the three-element endpoint; most calls hit the point record below,
        // so this path avoids the iterator records of array destructuring.
        const x = point[0]
        const y = point[1]
        const z = point[2]
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            return null
        }
        const transfer = state.vertexTransfers ??= { points: new WeakMap(), records: new Map() }
        const scale = Number(options?.lengthUnitScale) || 1
        const precision = Number(options?.modelPrecision) || 0
        let record = transfer.points.get(point)
        if (
            record &&
            record.scale === scale &&
            record.precision === precision &&
            StepEdgeParameters.#sameFinite(record.x, x) &&
            StepEdgeParameters.#sameFinite(record.y, y) &&
            StepEdgeParameters.#sameFinite(record.z, z)
        ) {
            return record
        }

        // The outer owner already identifies the full pole and knot arrays. Only a
        // caller's settings map needs the longer, geometry-qualified public key.
        const vertexKey = [point.join(','), scale, precision].join('|')
        record = transfer.records.get(vertexKey)
        // Array.join uses the same spelling for +0 and -0. Keep those distinct across
        // independent settings maps even though the existing public cache keys alias them.
        if (
            !record ||
            !StepEdgeParameters.#sameFinite(record.x, x) ||
            !StepEdgeParameters.#sameFinite(record.y, y) ||
            !StepEdgeParameters.#sameFinite(record.z, z)
        ) {
            // Declaring the later fields keeps them tagged: reading a retained parameter then
            // returns its stored number instead of boxing a fresh copy for every caller.
            record = { x, y, z, scale, precision, vertexKey, key: undefined, parameter: undefined }
            transfer.records.set(vertexKey, record)
        }
        transfer.points.set(point, record)
        return record
    }

    /**
     * Compares two finite numbers with `Object.is` semantics without passing doubles to a builtin.
     * @param {number} left Finite number.
     * @param {number} right Finite number.
     * @returns {boolean} Whether both have the same value, distinguishing +0 from -0.
     */
    static #sameFinite(left, right) {
        return left === right && (left !== 0 || 1 / left === 1 / right)
    }

    /**
     * Builds a stable cache key for one curve, vertex, and transfer-unit combination.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number[]} point Vertex point.
     * @param {object} options Transfer settings.
     * @returns {string} Exact numeric cache key.
     * @private
     */
    static #buildStepEdgeParameterCacheKey(curve, point, options) {
        return [
            StepEdgeParameters.#buildStepEdgeCurveCacheKey(curve),
            point.join(','),
            Number(options?.lengthUnitScale) || 1,
            Number(options?.modelPrecision) || 0
        ].join('|')
    }

    /**
     * Retains the geometry portion of a key only for read-only transferred curves.
     * Topology transfer context retains 3D curve geometry after edge binding; repeated
     * Point-to-curve projection requests vary their point, units and precision,
     * not that curve's poles or knots. Foreign mutable curves are inspected on every
     * query. Compare the opaque owner lifetime as well: an object reused in a later
     * transfer scope may contain different geometry. Weak keys retain no STEP graph.
     * @param {object} curve Complete B-spline descriptor.
     * @returns {string} Unchanged geometry portion of the ordinary parameter cache key.
     * @private
     */
    static #buildStepEdgeCurveCacheKey(curve) {
        const owner = StepGeometryScope.descriptorOwner(curve)
        const retained = owner ? StepEdgeParameters.#ownedCurveCacheKeys.get(curve) : null
        if (owner && retained?.owner === owner) {
            return retained.key
        }
        const key = [
            curve.degree,
            curve.domain?.[0],
            curve.domain?.[1],
            (curve.controlPoints ?? []).map((controlPoint) => controlPoint.join(',')).join(';'),
            (curve.knotVector ?? []).join(','),
            (curve.weights ?? []).join(',')
        ].join('|')
        if (owner) {
            StepEdgeParameters.#ownedCurveCacheKeys.set(curve, { owner, key })
        }
        return key
    }

    /**
     * Applies the first 3D edge parameter adjustment normalization branch.
     *
     * Every B-spline curve is bounded. For a geometrically open B-spline, clamp
     * projected vertex parameters to the curve's natural range before testing or repairing parameter
     * ordering. This deliberately happens after point-to-curve projection: the projector may use
     * its precision-derived extension to find a root just outside the natural range, but the retained
     * topological edge never stores that out-of-domain value on an open bounded curve.
     *
     * @param {number} parameter Raw point-to-curve projection parameter.
     * @param {number} domainStart Natural curve start parameter.
     * @param {number} domainEnd Natural curve end parameter.
     * @param {boolean} isClosed Natural-curve closure decision.
     * @returns {number} Parameter after open-bounded-curve clamping.
     * @private
     */
    static #updateOpenBoundedCurveParameter(parameter, domainStart, domainEnd, isClosed) {
        if (isClosed) {
            return parameter
        }
        return Math.max(domainStart, Math.min(domainEnd, parameter))
    }

    /**
     * Builds the per-knot-span distance lattice used by point-to-curve distance extrema for a B-spline curve.
     *
     * @param {object} curve B-spline curve with its extended adaptor domain.
     * @param {number[]} point Target point in working units.
     * @param {number} domainStart Original curve start parameter.
     * @param {number} domainEnd Original curve end parameter.
     * @returns {{parameter: number, state: object}[]} Distance samples.
     * @private
     */
    static #buildExtremaBsplineParameterSamples(curve, point, domainStart, domainEnd) {
        const degree = Math.max(Number(curve.degree) || 1, 1)
        const samplesPerSpan = degree + 1
        const uniqueKnots = StepEdgeParameters.#dedupeKnotVector(curve.knotVector).filter((parameter) => parameter >= domainStart && parameter <= domainEnd)
        if (uniqueKnots[0] !== domainStart) {
            uniqueKnots.unshift(domainStart)
        }
        if (uniqueKnots[uniqueKnots.length - 1] !== domainEnd) {
            uniqueKnots.push(domainEnd)
        }

        const samples = []
        for (let knotIndex = 0; knotIndex < uniqueKnots.length - 1; knotIndex += 1) {
            const first = knotIndex === 0 ? curve.domain[0] : uniqueKnots[knotIndex]
            const last = knotIndex === uniqueKnots.length - 2 ? curve.domain[1] : uniqueKnots[knotIndex + 1]
            const step = (last - first) / samplesPerSpan
            for (let sampleIndex = 0; sampleIndex < samplesPerSpan; sampleIndex += 1) {
                const parameter = first + step * sampleIndex
                samples.push(StepEdgeParameters.#buildExtremaLatticeSample(curve, point, parameter))
            }
        }
        samples.push(StepEdgeParameters.#buildExtremaLatticeSample(curve, point, curve.domain[1]))
        return samples
    }

    /**
     * Retains global curve distance search's point evaluation distance lattice independently of its second derivative root function.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {{ parameter: unknown, point: number[], distanceSquared: number, state: { point: number[], residual: number[], rawValue: number, value: number, derivative: number, distanceSquared: number } }} extrema lattice sample.
     */
    static #buildExtremaLatticeSample(curve, point, parameter) {
        const sampledPoint = BsplineCurve.evaluateAdaptorPoint(curve, parameter)
        const residual = sampledPoint.map((value, axis) => value - point[axis])
        return {
            parameter,
            point: sampledPoint,
            distanceSquared: Vector3.dot(residual, residual),
            state: StepEdgeParameters.#evaluateStepBsplineCurveState(curve, point, parameter)
        }
    }

    /**
     * Removes repeated entries from one flat knot vector without changing numeric values.
     *
     * @param {number[]} flatKnots Flat knot sequence.
     * @returns {number[]} Unique knots in source order.
     * @private
     */
    static #dedupeKnotVector(flatKnots) {
        const unique = []
        for (const knot of flatKnots ?? []) {
            if (unique.length === 0 || knot !== unique[unique.length - 1]) {
                unique.push(knot)
            }
        }
        return unique
    }

    /**
     * Selects the ordered close-sample and local extremum interval operations.
     *
     * @param {{parameter: number, state: object}[]} samples Distance lattice.
     * @returns {(number[]|{sampleParameter: number})[]} Search intervals and directly retained lattice points.
     * @private
     */
    static #resolveExtremaSearchOperations(samples) {
        if (samples.length < 2) {
            return []
        }

        const intervals = []
        for (let sampleIndex = 1; sampleIndex < samples.length - 1; sampleIndex += 1) {
            const previousDistance = samples[sampleIndex - 1].distanceSquared
            const currentDistance = samples[sampleIndex].distanceSquared
            const nextDistance = samples[sampleIndex + 1].distanceSquared
            if (currentDistance <= StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE * StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE) {
                intervals.push({ sampleParameter: samples[sampleIndex].parameter, samplePoint: samples[sampleIndex].point })
            }
            if (
                (currentDistance >= nextDistance && currentDistance >= previousDistance) ||
                (currentDistance <= nextDistance && currentDistance <= previousDistance)
            ) {
                StepEdgeParameters.#appendDistinctInterval(intervals, [samples[sampleIndex - 1].parameter, samples[sampleIndex + 1].parameter])
            }
        }

        const first = samples[0].state
        const second = samples[1].state
        if (
            samples[0].distanceSquared > StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE * StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE &&
            (first.rawValue * second.rawValue <= 0 ||
                Vector3.dot(first.residual, second.residual) <= 0 ||
                2 * Math.abs(first.rawValue) < StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE)
        ) {
            StepEdgeParameters.#appendDistinctInterval(intervals, [samples[0].parameter, samples[1].parameter])
        }

        const penultimate = samples[samples.length - 2].state
        const last = samples[samples.length - 1].state
        if (
            samples.at(-1).distanceSquared > StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE * StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE &&
            (penultimate.rawValue * last.rawValue <= 0 ||
                Vector3.dot(penultimate.residual, last.residual) <= 0 ||
                2 * Math.abs(last.rawValue) < StepEdgeParameters.#LINEAR_COINCIDENCE_TOLERANCE)
        ) {
            StepEdgeParameters.#appendDistinctInterval(intervals, [samples[samples.length - 2].parameter, samples[samples.length - 1].parameter])
        }
        return intervals
    }

    /**
     * Adds one search interval unless the same endpoints were already selected.
     *
     * @param {number[][]} intervals Existing intervals.
     * @param {number[]} candidate Candidate interval.
     * @returns {void}
     * @private
     */
    static #appendDistinctInterval(intervals, candidate) {
        if (!intervals.some((interval) => interval[0] === candidate[0] && interval[1] === candidate[1])) {
            intervals.push(candidate)
        }
    }

    /**
     * Evaluates the normalized point-to-curve extremum function and its derivative.
     *
     * @param {object} curve Working B-spline curve.
     * @param {number[]} point Target point.
     * @param {number} parameter Curve parameter.
     * @returns {{point: number[], residual: number[], rawValue: number, value: number, derivative: number, distanceSquared: number}} Extremum state.
     * @private
     */
    static #evaluateStepBsplineCurveState(curve, point, parameter) {
        const [curvePoint, firstDerivative, secondDerivative] = BsplineCurve.evaluateDerivatives(curve, parameter, 2)
        const residual = [curvePoint[0] - point[0], curvePoint[1] - point[1], curvePoint[2] - point[2]]
        const derivativeMagnitude = Math.sqrt(Vector3.dot(firstDerivative, firstDerivative))
        const rawValue = Vector3.dot(residual, firstDerivative)
        const value = rawValue / derivativeMagnitude
        const derivative =
            derivativeMagnitude +
            Vector3.dot(residual, secondDerivative) / derivativeMagnitude -
            (value * Vector3.dot(firstDerivative, secondDerivative)) / (derivativeMagnitude * derivativeMagnitude)
        return {
            point: curvePoint,
            residual,
            rawValue,
            value,
            derivative,
            distanceSquared: Vector3.dot(residual, residual)
        }
    }

    /**
     * Computes Euclidean point distance.
     *
     * @param {number[]} left First point.
     * @param {number[]} right Second point.
     * @returns {number} Euclidean distance.
     * @private
     */
    static #computedPointDistance(left, right) {
        const delta = [left[0] - right[0], left[1] - right[1], left[2] - right[2]]
        return Math.sqrt(Vector3.dot(delta, delta))
    }
}
