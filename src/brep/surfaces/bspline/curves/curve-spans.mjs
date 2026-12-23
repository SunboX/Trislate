import { BsplineSurfacePolynomial, BsplineEvaluationTrace } from '../evaluation/surface-evaluation-polynomials.mjs'
import {
    evaluateBsplineCurveCachePolynomialDerivatives,
    evaluateBsplineCurveCachePolynomialDerivativesInto
} from './curve-cache-evaluation.mjs'

/**
 * Converts homogeneous cached curve derivatives into Cartesian derivatives.
 *
 * @param {number[][]} weightedDerivatives Homogeneous derivatives from the cache polynomial.
 * @param {number} maxDerivativeOrder Highest derivative order present.
 * @returns {number[][]} Cartesian derivatives.
 * @private
 */
function resolveRationalBsplineCurveCacheDerivatives(weightedDerivatives, maxDerivativeOrder) {
    const inverse = 1 / weightedDerivatives[0][3]
    const point = weightedDerivatives[0].slice(0, 3)
    for (let component = 0; component < 3; component += 1) {
        point[component] *= inverse
    }
    const derivatives = [point]

    if (maxDerivativeOrder >= 1) {
        const firstWeightDerivative = weightedDerivatives[1][3]
        const firstDerivative = weightedDerivatives[1].slice(0, 3)
        for (let component = 0; component < 3; component += 1) {
            firstDerivative[component] -= firstWeightDerivative * point[component]
            firstDerivative[component] *= inverse
        }
        derivatives.push(firstDerivative)
    }

    if (maxDerivativeOrder >= 2) {
        const firstDerivative = derivatives[1]
        const firstWeightDerivative = weightedDerivatives[1][3]
        // B-spline curve evaluation and polynomial evaluation retain the requested rational derivative order even beyond the
        // polynomial degree: a linear denominator can give a degree-one curve nonzero second derivative.
        const secondHomogeneousDerivative = weightedDerivatives[2] ?? [0, 0, 0, 0]
        const secondWeightDerivative = secondHomogeneousDerivative[3]
        const secondDerivative = secondHomogeneousDerivative.slice(0, 3)
        for (let component = 0; component < 3; component += 1) {
            secondDerivative[component] -= 2 * firstWeightDerivative * firstDerivative[component]
            secondDerivative[component] -= secondWeightDerivative * point[component]
            secondDerivative[component] *= inverse
        }
        derivatives.push(secondDerivative)
    }

    if (maxDerivativeOrder >= 3) {
        const firstWeightDerivative = weightedDerivatives[1][3]
        const secondWeightDerivative = weightedDerivatives[2]?.[3] ?? 0
        const thirdHomogeneousDerivative = weightedDerivatives[3] ?? [0, 0, 0, 0]
        const thirdDerivative = thirdHomogeneousDerivative.slice(0, 3)
        // Rational polynomial differentiation subtracts increasing denominator orders before
        // multiplying by the reciprocal zeroth weight, including lower-degree curves.
        for (let component = 0; component < 3; component += 1) {
            thirdDerivative[component] -= 3 * firstWeightDerivative * derivatives[2][component]
            thirdDerivative[component] -= 3 * secondWeightDerivative * derivatives[1][component]
            thirdDerivative[component] -= thirdHomogeneousDerivative[3] * point[component]
            thirdDerivative[component] *= inverse
        }
        derivatives.push(thirdDerivative)
    }

    return derivatives
}

/**
 * Applies {@link resolveRationalBsplineCurveCacheDerivatives} to packed homogeneous rows.
 *
 * Rational polynomial differentiation reads the numerator and weight derivatives in place; only the
 * Cartesian vectors it produces are owned results. Every component follows the same
 * subtraction order and final multiplication by the reciprocal zeroth weight, and orders
 * above `presentOrder` read as zero rows exactly like the tuple version's padding.
 *
 * @param {ArrayLike<number>} rows Homogeneous derivatives; order `k` occupies `rows[offset + 4k]` through `rows[offset + 4k + 3]`.
 * @param {number} offset First scalar of the zeroth-order row.
 * @param {number} presentOrder Highest homogeneous order stored in `rows`.
 * @param {number} maxDerivativeOrder Highest Cartesian order to return.
 * @returns {number[][]} Newly owned Cartesian derivatives from order zero through `maxDerivativeOrder`.
 * @internal
 */
function resolveRationalBsplineCurveCacheDerivativeRows(rows, offset, presentOrder, maxDerivativeOrder) {
    if (maxDerivativeOrder >= 1 && presentOrder < 1) {
        // The tuple conversion requires a first homogeneous row; keep its exact behavior.
        const weightedDerivatives = [Array.from({ length: 4 }, (unusedValue, axis) => rows[offset + axis])]
        return resolveRationalBsplineCurveCacheDerivatives(weightedDerivatives, maxDerivativeOrder)
    }
    const inverse = 1 / rows[offset + 3]
    const pointX = rows[offset] * inverse
    const pointY = rows[offset + 1] * inverse
    const pointZ = rows[offset + 2] * inverse
    const derivatives = [[pointX, pointY, pointZ]]
    if (maxDerivativeOrder < 1) {
        return derivatives
    }

    const firstWeightDerivative = rows[offset + 7]
    const firstX = (rows[offset + 4] - firstWeightDerivative * pointX) * inverse
    const firstY = (rows[offset + 5] - firstWeightDerivative * pointY) * inverse
    const firstZ = (rows[offset + 6] - firstWeightDerivative * pointZ) * inverse
    derivatives.push([firstX, firstY, firstZ])
    if (maxDerivativeOrder < 2) {
        return derivatives
    }

    // A linear denominator still gives a degree-one curve nonzero second derivative; absent rows are zero.
    const secondOffset = presentOrder >= 2 ? offset + 8 : -1
    const secondWeightDerivative = secondOffset >= 0 ? rows[secondOffset + 3] : 0
    const doubledFirstWeightDerivative = 2 * firstWeightDerivative
    const secondX = ((secondOffset >= 0 ? rows[secondOffset] : 0) - doubledFirstWeightDerivative * firstX - secondWeightDerivative * pointX) * inverse
    const secondY = ((secondOffset >= 0 ? rows[secondOffset + 1] : 0) - doubledFirstWeightDerivative * firstY - secondWeightDerivative * pointY) * inverse
    const secondZ = ((secondOffset >= 0 ? rows[secondOffset + 2] : 0) - doubledFirstWeightDerivative * firstZ - secondWeightDerivative * pointZ) * inverse
    derivatives.push([secondX, secondY, secondZ])
    if (maxDerivativeOrder < 3) {
        return derivatives
    }

    // Rational polynomial differentiation subtracts increasing denominator orders before the reciprocal weight.
    const thirdOffset = presentOrder >= 3 ? offset + 12 : -1
    const thirdWeightDerivative = thirdOffset >= 0 ? rows[thirdOffset + 3] : 0
    const tripledFirstWeightDerivative = 3 * firstWeightDerivative
    const tripledSecondWeightDerivative = 3 * secondWeightDerivative
    derivatives.push([
        ((thirdOffset >= 0 ? rows[thirdOffset] : 0) -
            tripledFirstWeightDerivative * secondX -
            tripledSecondWeightDerivative * firstX -
            thirdWeightDerivative * pointX) *
            inverse,
        ((thirdOffset >= 0 ? rows[thirdOffset + 1] : 0) -
            tripledFirstWeightDerivative * secondY -
            tripledSecondWeightDerivative * firstY -
            thirdWeightDerivative * pointY) *
            inverse,
        ((thirdOffset >= 0 ? rows[thirdOffset + 2] : 0) -
            tripledFirstWeightDerivative * secondZ -
            tripledSecondWeightDerivative * firstZ -
            thirdWeightDerivative * pointZ) *
            inverse
    ])
    return derivatives
}

/**
 * Writes the first {@link resolveRationalBsplineCurveCacheDerivativeRows} orders into packed storage.
 *
 * Every component follows exactly the same subtraction order and final multiplication by the
 * reciprocal zeroth weight as the owning conversion; only the destination differs. Order `k` of
 * axis `a` lands at `out[3k + a]`. Orders from `maxDerivativeOrder + 1` through two are left untouched.
 *
 * @param {ArrayLike<number>} rows Homogeneous derivatives; order `k` occupies `rows[offset + 4k]` through `rows[offset + 4k + 3]`.
 * @param {number} offset First scalar of the zeroth-order row.
 * @param {number} presentOrder Highest homogeneous order stored in `rows`, at least one when a derivative is requested.
 * @param {number} maxDerivativeOrder Highest Cartesian order to write, one or two.
 * @param {Float64Array|number[]} out Destination for `3 * (maxDerivativeOrder + 1)` values; must not alias `rows`.
 * @returns {boolean} Whether the orders were written; false leaves the request to the owning conversion.
 * @internal
 */
function writeRationalBsplineCurveCacheDerivativeRows(rows, offset, presentOrder, maxDerivativeOrder, out) {
    if (maxDerivativeOrder < 1 || maxDerivativeOrder > 2 || presentOrder < 1) {
        return false
    }
    const inverse = 1 / rows[offset + 3]
    const pointX = rows[offset] * inverse
    const pointY = rows[offset + 1] * inverse
    const pointZ = rows[offset + 2] * inverse
    out[0] = pointX
    out[1] = pointY
    out[2] = pointZ

    const firstWeightDerivative = rows[offset + 7]
    const firstX = (rows[offset + 4] - firstWeightDerivative * pointX) * inverse
    const firstY = (rows[offset + 5] - firstWeightDerivative * pointY) * inverse
    const firstZ = (rows[offset + 6] - firstWeightDerivative * pointZ) * inverse
    out[3] = firstX
    out[4] = firstY
    out[5] = firstZ
    if (maxDerivativeOrder < 2) {
        return true
    }

    // A linear denominator still gives a degree-one curve nonzero second derivative; absent rows are zero.
    const secondOffset = presentOrder >= 2 ? offset + 8 : -1
    const secondWeightDerivative = secondOffset >= 0 ? rows[secondOffset + 3] : 0
    const doubledFirstWeightDerivative = 2 * firstWeightDerivative
    out[6] =
        ((secondOffset >= 0 ? rows[secondOffset] : 0) - doubledFirstWeightDerivative * firstX - secondWeightDerivative * pointX) * inverse
    out[7] =
        ((secondOffset >= 0 ? rows[secondOffset + 1] : 0) - doubledFirstWeightDerivative * firstY - secondWeightDerivative * pointY) *
        inverse
    out[8] =
        ((secondOffset >= 0 ? rows[secondOffset + 2] : 0) - doubledFirstWeightDerivative * firstZ - secondWeightDerivative * pointZ) *
        inverse
    return true
}

/** Evaluates span-local derivatives and maps control indices for periodic and rational curves. */
export class BsplineSpanDerivatives {
    // Synchronous Boehm knot-span reduction pole block; filled and consumed before each evaluation returns.
    static #poles = []

    /**
     * Applies local control point loading's pole wrapping, also used past nonperiodic trim bounds.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} index Unwrapped active-pole index.
     * @param {number} controlPointCount Curve pole count.
     * @returns {number} Pole-array index.
     * @internal
     */
    static resolveBsplineCurveControlPointIndex(curve, index, controlPointCount) {
        if (controlPointCount <= 0 || (curve?.periodic !== true && index < controlPointCount)) {
            return index
        }
        return ((index % controlPointCount) + controlPointCount) % controlPointCount
    }

    /**
     * Applies Boehm knot-span reduction and rational polynomial differentiation to the selected knot interval.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `controlPoints`, `weights`.
     * @param {number} degree Degree used by the operation.
     * @param {number} evaluatedParameter Evaluated parameter used by the operation.
     * @param {number} controlPointStart Control point start used by the operation.
     * @param {number[]} localKnots Local knots used by the operation.
     * @param {number} derivativeOrder Derivative order used by the operation.
     * @returns {number[][]|null} Newly owned Cartesian derivatives padded through `derivativeOrder`, or null when a pole is missing.
     */
    static evaluateCurveSpanDerivatives(curve, degree, evaluatedParameter, controlPointStart, localKnots, derivativeOrder) {
        const controlPointCount = curve.controlPoints.length
        const dimension = BsplineSpanDerivatives.shouldUseRationalBsplineCurveCache(curve, controlPointStart, degree, controlPointCount) ? 4 : 3
        // Bohm reduces the pole block in place; only the derivative vectors below escape.
        const poles = BsplineSurfacePolynomial.ensureScratch(BsplineSpanDerivatives.#poles, (degree + 1) * dimension)
        let poleOffset = 0
        for (let pointIndex = 0; pointIndex <= degree; pointIndex += 1) {
            const controlPointIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, controlPointStart + pointIndex, controlPointCount)
            const controlPoint = curve.controlPoints[controlPointIndex]
            if (!controlPoint) {
                return null
            }

            // The weight and depth are the values of `?? 1` and `?? 0`. Testing for a number first keeps a
            // double loaded from a holey array (one filled after `new Array(n)`) raw: the nullish test alone
            // compares the loaded hole-or-double with undefined and boxes every double.
            if (dimension === 4) {
                const storedWeight = curve.weights[controlPointIndex]
                const weight = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                poles[poleOffset] = controlPoint[0] * weight
                poles[poleOffset + 1] = controlPoint[1] * weight
                const depth = controlPoint[2]
                poles[poleOffset + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) * weight
                poles[poleOffset + 3] = weight
            } else {
                // Add positive zero when loading unweighted coordinates to normalize signed zero.
                poles[poleOffset] = controlPoint[0] + 0
                poles[poleOffset + 1] = controlPoint[1] + 0
                const depth = controlPoint[2]
                poles[poleOffset + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) + 0
            }
            poleOffset += dimension
        }

        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 3, degree))
        BsplineSurfacePolynomial.applyCacheBohm(evaluatedParameter, degree, maxDerivativeOrder, localKnots, dimension, poles)

        let resolvedDerivatives
        if (dimension === 4) {
            resolvedDerivatives = resolveRationalBsplineCurveCacheDerivativeRows(poles, 0, maxDerivativeOrder, Math.max(0, Math.min(Number(derivativeOrder) || 0, 3)))
        } else {
            resolvedDerivatives = []
            for (let order = 0; order <= maxDerivativeOrder; order += 1) {
                resolvedDerivatives.push(poles.slice(order * 3, order * 3 + 3))
            }
        }
        while (resolvedDerivatives.length <= derivativeOrder) {
            resolvedDerivatives.push([0, 0, 0])
        }
        return resolvedDerivatives
    }

    /**
     * Reports whether the active cached span has non-uniform weights.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} controlPointStart First active control-point index.
     * @param {number} degree B-spline degree.
     * @param {number} [controlPointCount=curve.controlPoints.length] Curve pole count.
     * @returns {boolean} Whether the span should be evaluated as rational.
     * @internal
     */
    static shouldUseRationalBsplineCurveCache(curve, controlPointStart, degree, controlPointCount = curve.controlPoints.length) {
        if (!Array.isArray(curve.weights)) {
            return false
        }

        const firstWeightIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, controlPointStart, controlPointCount)
        const firstWeight = curve.weights[firstWeightIndex] ?? 1
        for (let index = 1; index <= degree; index += 1) {
            const weightIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, controlPointStart + index, controlPointCount)
            if ((curve.weights[weightIndex] ?? 1) !== firstWeight) {
                return true
            }
        }
        return false
    }
}

/** Builds, retains and evaluates the B-spline curve span cache span polynomials of B-spline curves. */
export class BsplineCurveSpanEntries {
    static #entries = new WeakMap()
    // Keys and records of the last UV and the last XYZ adaptor served by interiorEntry. Tolerance checks
    // alternate between a 3D curve and its pcurve, so each result kind keeps its own pair. A slot never
    // answers for a replaced record: resolve() forgets both pairs when it stores a new one.
    static #uvKey = null
    static #uvRecord = null
    static #pointKey = null
    static #pointRecord = null
    // Synchronous work storage: the Bohm pole block, its knot window, one homogeneous
    // point and packed homogeneous derivative rows. Each method fills and consumes it before returning.
    static #poles = []
    static #knots = []
    static #rows = []
    // Local span coordinate of the next point or UV evaluation. The public entry writes it right
    // before the shared Horner loop reads it, so the double never crosses a call as a boxed argument.
    static #localParameter = new Float64Array(1)

    /**
     * Resolves immutable polynomial coefficients for one curve span.
     *
     * Records are keyed by the adaptor identity, or by the descriptor without one, like the
     * B-spline curve span cache owned by each 3D curve evaluator. The retained record also validates the
     * pole, knot and weight arrays, the degree and periodicity before reuse.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} span Located span index.
     * @param {number} degree Normalized curve degree.
     * @param {number} controlPointCount Curve control-point count.
     * @param {object|null} [cacheIdentity=null] Adaptor identity for a basis that differs from the pole array's shared record.
     * @returns {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}|null} Prepared span entry.
     */
    static resolve(curve, span, degree, controlPointCount, cacheIdentity = null) {
        // Records stay scoped to one adaptor lifetime (or one descriptor). A new 2D curve adaptor must
        // rebuild its coefficients from poles edited in place, so the pole array is not a shared key.
        const key = cacheIdentity ?? curve
        let curveEntry = BsplineCurveSpanEntries.#entries.get(key)
        if (!curveEntry || !BsplineCurveSpanEntries.#matches(curveEntry, curve, degree)) {
            curveEntry = {
                controlPoints: curve.controlPoints,
                knotVector: curve.knotVector,
                weights: curve.weights,
                degree,
                periodic: curve.periodic,
                firstSpan: span,
                firstEntry: null,
                spans: null,
                lastSpan: -1,
                lastEntry: null
            }
            BsplineCurveSpanEntries.#entries.set(key, curveEntry)
            BsplineCurveSpanEntries.#uvKey = null
            BsplineCurveSpanEntries.#pointKey = null
        }

        // 3D curve evaluator retains a B-spline curve span cache for its current knot span.
        // A curve evaluated in only one interval needs no index of other polynomials.
        if (span === curveEntry.firstSpan) {
            if (!curveEntry.firstEntry) {
                curveEntry.firstEntry = BsplineCurveSpanEntries.#prepare(curve, span, degree, controlPointCount)
            }
            return curveEntry.firstEntry
        }

        const cachedEntry = curveEntry.spans?.get(span)
        if (cachedEntry) {
            return cachedEntry
        }
        const preparedEntry = BsplineCurveSpanEntries.#prepare(curve, span, degree, controlPointCount)
        if (preparedEntry) {
            curveEntry.spans ??= new Map()
            curveEntry.spans.set(span, preparedEntry)
        }
        return preparedEntry
    }

    /**
     * Returns the cached polynomial for the same span that a full curve evaluation would use at an
     * interior parameter, without repeating that dispatch.
     *
     * Wire healing, tolerance checks and deflection sampling pass one descriptor at many consecutive
     * parameters, most of them in the span of the previous call. First
     * check whether the retained span still applies. Retrieve a different span from the
     * same record. Only nonperiodic bases with an existing, still matching record are served, inside an
     * operation scope without cache tracing. Everything else returns null and takes the complete dispatch:
     * trim endpoints (local position evaluation), periodic normalization, first evaluations and unsupported spans.
     *
     * @param {object} curve B-spline descriptor of this evaluation.
     * @param {number} parameter Requested parameter.
     * @param {number[]} bounds Trim interval; its members take the local position evaluation path.
     * @param {object|null} cacheIdentity Adaptor identity, or null for the descriptor's own record.
     * @param {boolean} isUv Whether the caller evaluates a pcurve UV, which selects the recent-record slot.
     * @returns {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}|null} Span entry
     * with dimension 3 or 4, or null when the caller must use the complete dispatch.
     */
    static interiorEntry(curve, parameter, bounds, cacheIdentity, isUv) {
        const record = BsplineCurveSpanEntries.#matchingRecord(curve, cacheIdentity, isUv)
        if (record === null) {
            return null
        }
        for (let index = 0; index < bounds.length; index += 1) {
            if (bounds[index] === parameter) {
                return null
            }
        }
        const knots = record.knotVector
        const last = record.lastSpan
        if (last >= 0) {
            const upper = knots[last + 1]
            // The same acceptance as the span search: strictly inside the span and away from its
            // upper knot by more than the knot spacing of knot span lookup.
            if (
                parameter > knots[last] &&
                parameter < upper &&
                upper - parameter > Math.max(Number.MIN_VALUE, Math.abs(parameter) * Number.EPSILON)
            ) {
                return record.lastEntry
            }
        }
        const span = BsplineSurfacePolynomial.locateCacheSpan(knots, record.degree, parameter)
        return span === null ? null : BsplineCurveSpanEntries.#retainedEntry(curve, record, span)
    }

    /**
     * Returns the polynomial of a span already selected by an adaptor, under the same conditions as
     * {@link BsplineCurveSpanEntries.interiorEntry}. The adaptor's own span validity replaces the search.
     * @param {object} curve B-spline descriptor of this evaluation.
     * @param {number} span Flat-knot span retained by the adaptor.
     * @returns {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}|null} Span entry, or
     * null when the caller must use the complete dispatch.
     */
    static selectedEntry(curve, span) {
        const record = BsplineCurveSpanEntries.#matchingRecord(curve, null, false)
        if (record === null) {
            return null
        }
        return record.lastSpan === span ? record.lastEntry : BsplineCurveSpanEntries.#retainedEntry(curve, record, span)
    }

    /**
     * Finds the retained record of a nonperiodic adaptor and checks every input of its polynomials again.
     * @param {object} curve B-spline descriptor of this evaluation.
     * @param {object|null} cacheIdentity Adaptor identity, or null for the descriptor's own record.
     * @param {boolean} isUv Which recent-record slot to use.
     * @returns {object|null} Matching record, or null when the complete dispatch must decide.
     */
    static #matchingRecord(curve, cacheIdentity, isUv) {
        if (!BsplineEvaluationTrace.isQuiet) {
            return null
        }
        const key = cacheIdentity ?? curve
        let record
        if (isUv) {
            record = BsplineCurveSpanEntries.#uvKey === key ? BsplineCurveSpanEntries.#uvRecord : undefined
        } else {
            record = BsplineCurveSpanEntries.#pointKey === key ? BsplineCurveSpanEntries.#pointRecord : undefined
        }
        if (record === undefined) {
            record = BsplineCurveSpanEntries.#entries.get(key)
            if (record === undefined) {
                return null
            }
            if (isUv) {
                BsplineCurveSpanEntries.#uvKey = key
                BsplineCurveSpanEntries.#uvRecord = record
            } else {
                BsplineCurveSpanEntries.#pointKey = key
                BsplineCurveSpanEntries.#pointRecord = record
            }
        }
        // A shortened pole array would lower the normalized degree of the complete dispatch.
        const isServed =
            curve.type === 'bspline_curve' &&
            BsplineCurveSpanEntries.#matches(record, curve, curve.degree) &&
            record.controlPoints.length > record.degree &&
            curve.periodic !== true &&
            curve.parameterPeriodic !== true
        return isServed ? record : null
    }

    /**
     * Selects one span of a matching record and remembers it as the record's current span.
     * @param {object} curve B-spline descriptor of this evaluation.
     * @param {object} record Matching per-basis record.
     * @param {number} span Located flat-knot span.
     * @returns {object|null} Span entry with dimension 3 or 4, or null when its polynomial is unavailable.
     */
    static #retainedEntry(curve, record, span) {
        let entry = span === record.firstSpan ? record.firstEntry : (record.spans?.get(span) ?? null)
        if (entry === null) {
            entry = BsplineCurveSpanEntries.#prepare(curve, span, record.degree, record.controlPoints.length)
            if (entry === null) {
                return null
            }
            if (span === record.firstSpan) {
                record.firstEntry = entry
            } else {
                record.spans ??= new Map()
                record.spans.set(span, entry)
            }
        }
        record.lastSpan = span
        record.lastEntry = entry
        return entry
    }

    /**
     * Reports whether a retained record was built from exactly this curve basis.
     * @param {{controlPoints: unknown, knotVector: unknown, weights: unknown, degree: number, periodic: unknown}} curveEntry Retained per-basis record.
     * @param {object} curve Curve descriptor being evaluated.
     * @param {number} degree Normalized curve degree.
     * @returns {boolean} Whether every input of the span polynomials is identical.
     */
    static #matches(curveEntry, curve, degree) {
        return (
            curveEntry.controlPoints === curve.controlPoints &&
            curveEntry.knotVector === curve.knotVector &&
            curveEntry.weights === curve.weights &&
            curveEntry.degree === degree &&
            curveEntry.periodic === curve.periodic
        )
    }

    /**
     * Applies cached B-spline point evaluation on one prepared span, returning a newly owned Cartesian point.
     * @param {{dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry.
     * @param {number} localParameter Normalized parameter inside the span.
     * @returns {number[]} Newly owned XYZ point.
     */
    static evaluatePoint(entry, localParameter) {
        BsplineCurveSpanEntries.#localParameter[0] = localParameter
        return BsplineCurveSpanEntries.#evaluateLocalPoint(entry)
    }

    /**
     * Applies cached B-spline point evaluation at a curve parameter of the entry's span. The local coordinate is
     * `(parameter - spanStart) / spanLength`, the normalization of cached B-spline point evaluation.
     * @param {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry.
     * @param {number} parameter Curve parameter inside, or extrapolated from, the span.
     * @returns {number[]} Newly owned XYZ point.
     */
    static evaluatePointAtParameter(entry, parameter) {
        BsplineCurveSpanEntries.#localParameter[0] = (parameter - entry.spanStart) / entry.spanLength
        return BsplineCurveSpanEntries.#evaluateLocalPoint(entry)
    }

    /**
     * Evaluates the span polynomial at the stored local coordinate. Each component follows the
     * descending polynomial evaluation Horner recurrence of BsplineSurfacePolynomial.evaluateCachePolynomial. Rational
     * spans divide each coordinate directly by the actual weight, as local curve polynomial evaluation does.
     * @param {{dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry.
     * @returns {number[]} Newly owned XYZ point.
     */
    static #evaluateLocalPoint(entry) {
        const parameter = BsplineCurveSpanEntries.#localParameter[0]
        const { coefficients, degree, dimension } = entry
        if (dimension !== 3 && dimension !== 4) {
            return BsplineSurfacePolynomial.evaluateCachePolynomial(parameter, degree, dimension, coefficients)
        }
        let row = degree * dimension
        let x = coefficients[row]
        let y = coefficients[row + 1]
        let z = coefficients[row + 2]
        if (dimension === 3) {
            while (row > 0) {
                row -= 3
                x = x * parameter + coefficients[row]
                y = y * parameter + coefficients[row + 1]
                z = z * parameter + coefficients[row + 2]
            }
            return [x, y, z]
        }
        let weight = coefficients[row + 3]
        while (row > 0) {
            row -= 4
            x = x * parameter + coefficients[row]
            y = y * parameter + coefficients[row + 1]
            z = z * parameter + coefficients[row + 2]
            weight = weight * parameter + coefficients[row + 3]
        }
        return [x / weight, y / weight, z / weight]
    }

    /**
     * Writes {@link BsplineCurveSpanEntries.evaluatePointAtParameter}'s XYZ into caller storage. Only
     * three- and four-component entries, the dimensions #prepare builds, have this packed form.
     * @param {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry with `dimension` 3 or 4.
     * @param {number} parameter Curve parameter inside, or extrapolated from, the span.
     * @param {number[]|Float64Array} out Caller-owned destination, separate from the entry's coefficients.
     * @param {number} offset Index receiving X; Y and Z follow it.
     * @returns {void}
     */
    static writePointAtParameter(entry, parameter, out, offset) {
        BsplineCurveSpanEntries.#localParameter[0] = (parameter - entry.spanStart) / entry.spanLength
        BsplineCurveSpanEntries.#writeLocalPoint(entry, out, offset)
    }

    /**
     * Stores the three- or four-component Horner result of #evaluateLocalPoint, with the same
     * recurrences and the same direct rational division, at the stored local coordinate.
     * @param {{dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry with `dimension` 3 or 4.
     * @param {number[]|Float64Array} out Caller-owned destination.
     * @param {number} offset Index receiving X.
     * @returns {void}
     */
    static #writeLocalPoint(entry, out, offset) {
        const parameter = BsplineCurveSpanEntries.#localParameter[0]
        const { coefficients, degree, dimension } = entry
        let row = degree * dimension
        let x = coefficients[row]
        let y = coefficients[row + 1]
        let z = coefficients[row + 2]
        if (dimension === 3) {
            while (row > 0) {
                row -= 3
                x = x * parameter + coefficients[row]
                y = y * parameter + coefficients[row + 1]
                z = z * parameter + coefficients[row + 2]
            }
        } else {
            let weight = coefficients[row + 3]
            while (row > 0) {
                row -= 4
                x = x * parameter + coefficients[row]
                y = y * parameter + coefficients[row + 1]
                z = z * parameter + coefficients[row + 2]
                weight = weight * parameter + coefficients[row + 3]
            }
            x /= weight
            y /= weight
            z /= weight
        }
        // As in #writeLocalUv, each receiver kind has its own store sites so neither boxes the doubles.
        if (out instanceof Float64Array) {
            out[offset] = x
            out[offset + 1] = y
            out[offset + 2] = z
        } else {
            out[offset] = x
            out[offset + 1] = y
            out[offset + 2] = z
        }
    }

    /**
     * Evaluates a 2D point from the existing span polynomial.
     * @param {{dimension: number, degree: number, coefficients: number[]}} entry Coefficients in XYZ or XYZW row order.
     * @param {number} parameter Local span parameter.
     * @param {Float64Array|number[]} out Storage owned by the receiving pcurve adaptor.
     * @param {number} offset Destination index of the first coordinate.
     * @returns {void}
     */
    static writeUv(entry, parameter, out, offset) {
        BsplineCurveSpanEntries.#localParameter[0] = parameter
        BsplineCurveSpanEntries.#writeLocalUv(entry, out, offset)
    }

    /**
     * Evaluates a 2D point at a curve parameter within the cached span, normalized
     * as `(parameter - spanStart) / spanLength`.
     * @param {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry.
     * @param {number} parameter Curve parameter inside, or extrapolated from, the span.
     * @param {Float64Array|number[]} out Storage owned by the receiving pcurve adaptor.
     * @param {number} offset Destination index of the first coordinate.
     * @returns {void}
     */
    static writeUvAtParameter(entry, parameter, out, offset) {
        BsplineCurveSpanEntries.#localParameter[0] = (parameter - entry.spanStart) / entry.spanLength
        BsplineCurveSpanEntries.#writeLocalUv(entry, out, offset)
    }

    /**
     * Writes the UV of the stored local coordinate. Each coordinate has its own descending polynomial evaluation
     * Horner recurrence. A rational pcurve divides both by the evaluated weight.
     * @param {{dimension: number, degree: number, coefficients: number[]}} entry Coefficients in XYZ or XYZW row order.
     * @param {Float64Array|number[]} out Storage owned by the receiving pcurve adaptor.
     * @param {number} offset Destination index of the first coordinate.
     * @returns {void}
     */
    static #writeLocalUv(entry, out, offset) {
        const parameter = BsplineCurveSpanEntries.#localParameter[0]
        const { coefficients, degree, dimension } = entry
        let row = degree * dimension
        let u = coefficients[row]
        let v = coefficients[row + 1]
        if (dimension === 4) {
            let weight = coefficients[row + 3]
            while (row > 0) {
                row -= 4
                u = u * parameter + coefficients[row]
                v = v * parameter + coefficients[row + 1]
                weight = weight * parameter + coefficients[row + 3]
            }
            u /= weight
            v /= weight
        } else {
            while (row > 0) {
                row -= 3
                u = u * parameter + coefficients[row]
                v = v * parameter + coefficients[row + 1]
            }
        }
        // Pcurve adaptors pass both packed Float64Array storage and ordinary UV arrays. One
        // keyed store site seeing both receivers stores through a polymorphic access that boxes
        // each double; one site per receiver kind keeps both stores raw. The assignments are equal.
        if (out instanceof Float64Array) {
            out[offset] = u
            out[offset + 1] = v
        } else {
            out[offset] = u
            out[offset + 1] = v
        }
    }

    /**
     * Evaluates one already selected B-spline curve span cache polynomial using its position and first two derivatives arithmetic.
     * Rational entries take the trace-free {@link BsplineCurveSpanEntries.evaluateRationalDerivatives}
     * path unless curve or iso cache tracing is active.
     * @param {{ spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[] }} spanEntry Span entry used by the operation.
     * @param {number} evaluatedParameter Evaluated parameter used by the operation.
     * @param {number} derivativeOrder Derivative order used by the operation.
     * @param {object} traceFlags Input trace flags supplying `curveCache`, `isoCache`.
     * @param {number} span Span used by the operation.
     * @returns {number[][]} Prepared curve derivatives.
     */
    static evaluatePreparedDerivatives(spanEntry, evaluatedParameter, derivativeOrder, traceFlags, span) {
        const { spanStart, spanLength, dimension, degree: preparedDegree, coefficients } = spanEntry
        if (dimension === 4 && !traceFlags.curveCache && !traceFlags.isoCache) {
            return BsplineCurveSpanEntries.evaluateRationalDerivatives(spanEntry, evaluatedParameter, derivativeOrder)
        }

        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 3, preparedDegree))
        const localParameter = (evaluatedParameter - spanStart) / spanLength
        const derivatives = evaluateBsplineCurveCachePolynomialDerivatives(
            localParameter,
            preparedDegree,
            dimension,
            coefficients,
            maxDerivativeOrder
        )
        if (traceFlags.curveCache) {
            BsplineEvaluationTrace.traceCurveCachePoint(evaluatedParameter, span, spanEntry, localParameter, derivatives[0])
        }
        let scale = 1
        for (let order = 1; order <= maxDerivativeOrder; order += 1) {
            scale /= spanLength
            for (let axis = 0; axis < dimension; axis += 1) {
                derivatives[order][axis] *= scale
            }
        }

        // Local curve polynomial evaluation uses direct division. Its derivative methods
        // instead call rational polynomial differentiation and multiply by the inverse weight.
        const resolvedDerivatives =
            dimension === 4 && maxDerivativeOrder === 0
                ? [derivatives[0].slice(0, 3).map((value) => value / derivatives[0][3])]
                : dimension === 4
                  ? resolveRationalBsplineCurveCacheDerivatives(derivatives, Math.max(0, Math.min(Number(derivativeOrder) || 0, 3)))
                  : derivatives
        if (dimension === 4 && traceFlags.isoCache) {
            console.log(
                'ISO_CACHE',
                JSON.stringify({ localParameter, spanLength, coefficients, homogeneous: derivatives, cartesian: resolvedDerivatives })
            )
        }
        while (resolvedDerivatives.length <= derivativeOrder) {
            resolvedDerivatives.push([0, 0, 0])
        }
        return resolvedDerivatives
    }

    /**
     * Writes the first or second derivative of a prepared span to packed storage without tracing.
     *
     * Produces exactly the values of {@link BsplineCurveSpanEntries.evaluatePreparedDerivatives} with
     * inactive trace flags. Evaluate the XYZ Horner chains for both derivative orders in the
     * same order as the shared packed recurrence, and each order is rescaled by the same running
     * reciprocal of the span length. Rational spans convert through rational polynomial differentiation as before.
     * Position, first and second derivative occupy `out[0..2]`, `out[3..5]` and `out[6..8]`; a second
     * order beyond the polynomial degree is written as zero, like the owning result's padding.
     *
     * @param {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry.
     * @param {number} evaluatedParameter Curve parameter inside the span.
     * @param {number} derivativeOrder Requested highest derivative order, one or two.
     * @param {Float64Array} out Caller-owned destination for nine values.
     * @returns {boolean} Whether `out` holds the request; false leaves it to the owning evaluator.
     */
    static writePreparedDerivatives(entry, evaluatedParameter, derivativeOrder, out) {
        if (derivativeOrder !== 1 && derivativeOrder !== 2) {
            return false
        }
        const { spanStart, spanLength, dimension, degree } = entry
        if (dimension !== 3 && dimension !== 4) {
            return false
        }
        const maxDerivativeOrder = Math.min(derivativeOrder, degree)
        if (maxDerivativeOrder < 1) {
            return false
        }
        const localParameter = (evaluatedParameter - spanStart) / spanLength
        const rows = evaluateBsplineCurveCachePolynomialDerivativesInto(
            localParameter,
            degree,
            dimension,
            entry.coefficients,
            maxDerivativeOrder,
            BsplineSurfacePolynomial.ensureScratch(BsplineCurveSpanEntries.#rows, 16)
        )
        // Local-parameter derivatives become curve-parameter derivatives order by order.
        let scale = 1
        for (let order = 1; order <= maxDerivativeOrder; order += 1) {
            scale /= spanLength
            for (let axis = 0; axis < dimension; axis += 1) {
                rows[order * dimension + axis] *= scale
            }
        }
        if (dimension === 4) {
            return writeRationalBsplineCurveCacheDerivativeRows(rows, 0, maxDerivativeOrder, derivativeOrder, out)
        }
        const written = 3 * (maxDerivativeOrder + 1)
        for (let index = 0; index < written; index += 1) {
            out[index] = rows[index]
        }
        for (let index = written; index < 3 * (derivativeOrder + 1); index += 1) {
            out[index] = 0
        }
        return true
    }

    /**
     * Evaluates a prepared rational span through third order without tracing.
     *
     * The homogeneous Horner rows and their span-length scaling live in scratch storage; only
     * the Cartesian vectors escape. When computing only the point, divide by the
     * weight directly. For derivative requests use the rational quotient
     * rule. Orders above the requested limit are zero vectors.
     *
     * @param {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}} entry Prepared span entry with `dimension === 4`.
     * @param {number} evaluatedParameter Curve parameter inside the span.
     * @param {number} derivativeOrder Requested highest derivative order.
     * @returns {number[][]} Newly owned Cartesian derivatives, padded through `derivativeOrder`.
     */
    static evaluateRationalDerivatives(entry, evaluatedParameter, derivativeOrder) {
        const { spanStart, spanLength, degree } = entry
        const requestedOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 3))
        const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 3, degree))
        const localParameter = (evaluatedParameter - spanStart) / spanLength
        const rows = evaluateBsplineCurveCachePolynomialDerivativesInto(
            localParameter,
            degree,
            4,
            entry.coefficients,
            maxDerivativeOrder,
            BsplineSurfacePolynomial.ensureScratch(BsplineCurveSpanEntries.#rows, 16)
        )
        // Local-parameter derivatives become curve-parameter derivatives order by order.
        let scale = 1
        for (let order = 1; order <= maxDerivativeOrder; order += 1) {
            scale /= spanLength
            for (let axis = 0; axis < 4; axis += 1) {
                rows[order * 4 + axis] *= scale
            }
        }

        const derivatives =
            maxDerivativeOrder === 0
                ? [[rows[0] / rows[3], rows[1] / rows[3], rows[2] / rows[3]]]
                : resolveRationalBsplineCurveCacheDerivativeRows(rows, 0, maxDerivativeOrder, requestedOrder)
        while (derivatives.length <= derivativeOrder) {
            derivatives.push([0, 0, 0])
        }
        return derivatives
    }

    /**
     * Builds immutable polynomial coefficients for one curve span.
     * The pole block and knot window are scratch; only the exact-length coefficient table is retained.
     *
     * @param {object} curve B-spline curve descriptor.
     * @param {number} span Located span index.
     * @param {number} degree Normalized curve degree.
     * @param {number} controlPointCount Curve control-point count.
     * @returns {{spanStart: number, spanLength: number, dimension: number, degree: number, coefficients: number[]}|null} Prepared span entry.
     */
    static #prepare(curve, span, degree, controlPointCount) {
        const spanStart = curve.knotVector[span]
        const spanLength = curve.knotVector[span + 1] - spanStart
        // Curve span cache parameters retains the actual nonzero span length; it has no
        // absolute small-span rejection before local span reduction and point evaluation.
        if (!Number.isFinite(spanLength) || spanLength === 0) {
            return null
        }

        const controlPointStart = span - degree
        if (controlPointStart < 0 || (curve?.periodic !== true && controlPointStart + degree >= controlPointCount)) {
            return null
        }

        const dimension = BsplineSpanDerivatives.shouldUseRationalBsplineCurveCache(curve, controlPointStart, degree, controlPointCount) ? 4 : 3
        const coefficientCount = (degree + 1) * dimension
        const poles = BsplineSurfacePolynomial.ensureScratch(BsplineCurveSpanEntries.#poles, coefficientCount)
        let poleIndex = 0
        for (let pointIndex = 0; pointIndex <= degree; pointIndex += 1) {
            const controlPointIndex = BsplineSpanDerivatives.resolveBsplineCurveControlPointIndex(curve, controlPointStart + pointIndex, controlPointCount)
            const controlPoint = curve.controlPoints[controlPointIndex]
            if (!controlPoint) {
                return null
            }

            // The weight and depth are the values of `?? 1` and `?? 0`. Testing for a number first keeps a
            // double loaded from a holey array (one filled after `new Array(n)`) raw: the nullish test alone
            // compares the loaded hole-or-double with undefined and boxes every double.
            if (dimension === 4) {
                const storedWeight = curve.weights[controlPointIndex]
                const weight = typeof storedWeight === 'number' ? storedWeight : (storedWeight ?? 1)
                poles[poleIndex] = controlPoint[0] * weight
                poles[poleIndex + 1] = controlPoint[1] * weight
                const depth = controlPoint[2]
                poles[poleIndex + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) * weight
                poles[poleIndex + 3] = weight
            } else {
                // Add positive zero when loading unweighted coordinates to normalize signed zero.
                poles[poleIndex] = controlPoint[0] + 0
                poles[poleIndex + 1] = controlPoint[1] + 0
                const depth = controlPoint[2]
                poles[poleIndex + 2] = (typeof depth === 'number' ? depth : (depth ?? 0)) + 0
            }
            poleIndex += dimension
        }

        const localKnots = BsplineSurfacePolynomial.copyCacheKnots(
            curve.knotVector,
            span,
            degree,
            BsplineSurfacePolynomial.ensureScratch(BsplineCurveSpanEntries.#knots, 2 * degree)
        )
        BsplineSurfacePolynomial.convertOwnedSpan(spanStart, degree, localKnots, dimension, poles)

        // Curve span cache construction scales each converted row in order.
        let coefficient = 1
        for (let degreeIndex = 0; degreeIndex <= degree; degreeIndex += 1) {
            const poleOffset = degreeIndex * dimension
            for (let axis = 0; axis < dimension; axis += 1) {
                poles[poleOffset + axis] *= coefficient
            }
            coefficient *= spanLength / (degreeIndex + 1)
        }

        return { spanStart, spanLength, dimension, degree, coefficients: poles.slice(0, coefficientCount) }
    }
}
