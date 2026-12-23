import { resolveAdaptorCacheSpan } from '../adaptors/adaptor-boundary-state.mjs'
import { BsplineEvaluationTrace, BsplineSurfacePolynomial } from '../evaluation/surface-evaluation-polynomials.mjs'
import { StepMeshingScope } from '../../../transfer/step-meshing-scope.mjs'

/**
 * Proves that the spans of a polynomial B-spline are traversed at similar mean speeds, without evaluating a point.
 *
 * On each span the derivative is a weighted mean of as many control vectors as the curve has degrees. Its squared length is
 * the same weighted mean of the scalar products of all pairs of these vectors, so it lies between the smallest and the
 * largest of them. Both bounds hold for the length of any polygon between points of a span, divided by its parameter length.
 * @param {import('./types.mjs').PointCurve} curve Source poles, expanded knots and optional weights.
 * @param {number} first Start of the interval.
 * @param {number} last End of the interval.
 * @param {number} limit Ratio between the largest and the smallest mean speed that must not be reached.
 * @returns {boolean} Whether the ratio stays below the limit for every sampling. False leaves the question open, for example
 *     for a rational curve, a span that turns by more than a right angle or an interval too short for its coordinates.
 */
export function hasBoundedSpeedRatio(curve, first, last, limit) {
    const { controlPoints: poles, degree, knotVector: knots } = curve
    const count = poles?.length
    if (curve.weights || knots?.length !== count + degree + 1 || !(first >= knots[degree] && first < last && last <= knots[count])) {
        return false
    }
    const vectors = new Float64Array(3 * count)
    let ready = 0
    let largest = 0
    let smallest = Infinity
    let shortest = Infinity
    for (let span = degree; span < count; span += 1) {
        const length = Math.min(knots[span + 1], last) - Math.max(knots[span], first)
        if (!(length > 0)) {
            continue
        }
        if (span > degree && knots[span - degree] === knots[span]) {
            // The curve can jump at this knot, and a sample beside it can read either end of the gap.
            return false
        }
        shortest = Math.min(shortest, length)
        // Adjacent spans share all control vectors but the last ones, so only pairs with a new vector remain.
        for (let index = Math.max(ready, span - degree); index < span; index += 1) {
            const factor = degree / (knots[index + degree + 1] - knots[index + 1])
            const start = poles[index]
            const end = poles[index + 1]
            const x = (vectors[3 * index] = factor * (end[0] - start[0]))
            const y = (vectors[3 * index + 1] = factor * (end[1] - start[1]))
            const z = (vectors[3 * index + 2] = factor * (end[2] - start[2]))
            largest = Math.max(largest, x * x + y * y + z * z)
            for (let other = span - degree; other <= index; other += 1) {
                smallest = Math.min(smallest, x * vectors[3 * other] + y * vectors[3 * other + 1] + z * vectors[3 * other + 2])
            }
        }
        ready = span
    }
    let reach = 0
    for (const pole of poles) {
        reach = Math.max(reach, Math.abs(pole[0]), Math.abs(pole[1]), Math.abs(pole[2]))
    }
    // Evaluated points deviate from the curve by rounding, which weighs most on the shortest span. The error bound is far
    // above that deviation, and half of the limit covers the rounding of the bounds themselves. A negative product and
    // invalid coordinates give NaN, which fails the comparison.
    const error = (1e-10 * reach) / shortest
    return Math.sqrt(largest) + error < 0.5 * limit * (Math.sqrt(smallest) - error)
}

/**
 * Evaluates a point on a complete, contiguous degree-one or degree-two B-spline span.
 * B-spline evaluation reduces adjacent poles by X * P + (1 - X) * Q. The homogeneous
 * weight follows the same reduction, with a single division per ordinate at the end.
 * @param {import('./types.mjs').PointCurve} curve Source poles, expanded knots and optional weights.
 * @param {number} start First active pole. The local knot window starts at the next index.
 * @param {number} degree Effective degree, either one or two.
 * @param {boolean} rational Whether the active weights vary, as determined by B-spline evaluation setup.
 * @param {number} parameter Parameter already located in the requested span.
 * @returns {number[]} Independent Cartesian XYZ, including zero depth for planar poles.
 */
export function evaluateLowDegreePoint(curve, start, degree, rational, parameter) {
    const poles = curve.controlPoints
    const knots = curve.knotVector
    const a = poles[start]
    const b = poles[start + 1]
    // Add positive zero to Cartesian poles before blending to normalize signed zero.
    const aw = rational ? (curve.weights[start] ?? 1) : 1
    const ax = rational ? a[0] * aw : a[0] + 0
    const ay = rational ? a[1] * aw : a[1] + 0
    const az = rational ? (a[2] ?? 0) * aw : (a[2] ?? 0) + 0
    const bw = rational ? (curve.weights[start + 1] ?? 1) : 1
    const bx = rational ? b[0] * bw : b[0] + 0
    const by = rational ? b[1] * bw : b[1] + 0
    const bz = rational ? (b[2] ?? 0) * bw : (b[2] ?? 0) + 0

    const right = knots[start + degree + 1]
    const width = right - knots[start + 1]
    const leftScale = width === 0 ? 0 : (right - parameter) / width
    const rightScale = 1 - leftScale
    const x = ax * leftScale + rightScale * bx
    const y = ay * leftScale + rightScale * by
    const z = az * leftScale + rightScale * bz
    const weight = aw * leftScale + rightScale * bw
    if (degree === 1) {
        return rational ? [x / weight, y / weight, z / weight] : [x, y, z]
    }

    // The second pair advances both knot indices. The final reduction then
    // uses the inner two knots of the original four-knot window.
    const c = poles[start + 2]
    const cw = rational ? (curve.weights[start + 2] ?? 1) : 1
    const cx = rational ? c[0] * cw : c[0] + 0
    const cy = rational ? c[1] * cw : c[1] + 0
    const cz = rational ? (c[2] ?? 0) * cw : (c[2] ?? 0) + 0
    const nextRight = knots[start + 4]
    const innerLeft = knots[start + 2]
    const nextWidth = nextRight - innerLeft
    const nextLeftScale = nextWidth === 0 ? 0 : (nextRight - parameter) / nextWidth
    const nextRightScale = 1 - nextLeftScale
    const innerWidth = right - innerLeft
    const innerLeftScale = innerWidth === 0 ? 0 : (right - parameter) / innerWidth
    const innerRightScale = 1 - innerLeftScale
    const finalX = x * innerLeftScale + innerRightScale * (bx * nextLeftScale + nextRightScale * cx)
    const finalY = y * innerLeftScale + innerRightScale * (by * nextLeftScale + nextRightScale * cy)
    const finalZ = z * innerLeftScale + innerRightScale * (bz * nextLeftScale + nextRightScale * cz)
    if (!rational) {
        return [finalX, finalY, finalZ]
    }
    const finalWeight = weight * innerLeftScale + innerRightScale * (bw * nextLeftScale + nextRightScale * cw)
    return [finalX / finalWeight, finalY / finalWeight, finalZ / finalWeight]
}

/**
 * Samples a private Cartesian spline for polyline projection.
 * Curve point evaluation retains its B-spline curve span cache across consecutive stations.
 * Keeping the active polynomial and its three Horner accumulators local avoids
 * allocating an XYZ at every station. Only the closest retained point escapes.
 * @param {object} curve Internally extracted iso curve in working coordinates.
 * @param {number[]} domain Original adaptor trim limits used by local position evaluation.
 * @param {{span:number|null}} state geometry evaluation span shared with subsequent derivative calls.
 * @param {object|null} input Private STEP evaluation lifetime.
 * @param {function(object,number,number,number): object|null} prepare Compiles the selected polynomial interval.
 * @param {function(number):number[]} ordinary Complete curve point evaluation evaluator.
 * @returns {import('./types.mjs').ProjectedSegmentSampler|null} Batch sampler for this adaptor, or null for the generic curve path.
 */
export function createProjectedSegmentSampler(curve, domain, state, input, prepare, ordinary) {
    if (!StepMeshingScope.isPrivateStepGeometryInputActive(input, true) || curve?.type !== 'bspline_curve' ||
        curve.weights || curve.periodic || curve.parameterPeriodic) {
        return null
    }
    const flags = BsplineEvaluationTrace.resolveTraceFlags()
    if (flags.curveCache || flags.isoCache || !(domain?.[0] < domain?.[1])) {
        return null
    }
    const degree = curve.degree
    const count = curve.controlPoints.length
    if (!(degree > 0 && degree < count && curve.knotVector.length >= 2 * degree + 2)) {
        return null
    }
    let previousSpan = null
    let polynomial = null
    /**
     * Visits every sample, including the endpoint computed as start + step * count.
     * The retained span advances even when a station loses the distance comparison.
     * @param {number[]} target Point being projected.
     * @param {number} start Parameter of the first station.
     * @param {number} step Parameter increment between stations.
     * @param {number} segments Number of intervals; both endpoints participate.
     * @param {number} limit Previous retained gap squared.
     * @returns {{parameter:number,point:number[],distance:number}|null} Strictly nearer sample, or null when the previous one wins.
     */
    return (target, start, step, segments, limit) => {
        const privateGeometry = StepMeshingScope.isPrivateStepGeometryInputActive(input, true)
        // The station and the retained sample stay plain numbers: a coordinate that starts as
        // undefined, or a parameter that starts as null, is boxed at every assignment.
        let found = false
        let closest = 0
        let bestX = 0
        let bestY = 0
        let bestZ = 0
        for (let index = 0; index <= segments; index++) {
            const parameter = start + step * index
            let x = 0
            let y = 0
            let z = 0
            // The Horner loop runs at least once (degree > 0), so it always yields a number.
            let evaluated = false
            if (privateGeometry && parameter > domain[0] && parameter < domain[1]) {
                const span = resolveAdaptorCacheSpan(curve, parameter, state, degree)
                if (span !== previousSpan || !polynomial) {
                    polynomial = span === null ? null : prepare(curve, span, degree, count)
                    previousSpan = span
                }
                if (polynomial) {
                    const t = (parameter - polynomial.spanStart) / polynomial.spanLength
                    const coefficients = polynomial.coefficients
                    let offset = degree * 3
                    x = coefficients[offset]
                    y = coefficients[offset + 1]
                    z = coefficients[offset + 2]
                    while (offset > 0) {
                        offset -= 3
                        x = x * t + coefficients[offset]
                        y = y * t + coefficients[offset + 1]
                        z = z * t + coefficients[offset + 2]
                    }
                    evaluated = true
                }
            }
            if (!evaluated) {
                const point = ordinary(parameter)
                x = point[0]
                y = point[1]
                z = point[2]
            }
            const distance = (target[0] - x) ** 2 + (target[1] - y) ** 2 + (target[2] - z) ** 2
            if (distance < limit) {
                limit = distance
                found = true
                closest = parameter
                bestX = x
                bestY = y
                bestZ = z
            }
        }
        return found ? { parameter: closest, point: [bestX, bestY, bestZ], distance: limit } : null
    }
}

/**
 * Evaluates a Cartesian cubic B-spline directly on its four active poles.
 * A cubic de Boor reduction has three blends on the first row, two on the next
 * and one on the last. The weights belong to the flat-knot interval, independent
 * of the XYZ component. Keep the multiply-then-add order in each blend.
 * The position goes to packed storage. The parameter is read from storage as well:
 * the kernel is called without inlining, and a computed double argument would be boxed.
 * @param {number[][]} poles Cartesian control points in working units.
 * @param {number} first Index of the first of four consecutive control points.
 * @param {number[]} knots Full flat-knot array in the curve parameterization.
 * @param {Float64Array} parameters Storage holding the parameter after normalization and trim handling.
 * @param {number} parameterIndex Index of the parameter inside `parameters`.
 * @param {Float64Array} out Destination receiving X, Y and Z.
 * @param {number} offset Index of X inside `out`.
 * @returns {void}
 */
export function writeCartesianCubic(poles, first, knots, parameters, parameterIndex, out, offset) {
    const parameter = parameters[parameterIndex]
    const start = first + 1
    const firstKnot = knots[start]
    const secondKnot = knots[start + 1]
    const thirdKnot = knots[start + 2]
    const fourthKnot = knots[start + 3]
    const fifthKnot = knots[start + 4]
    const sixthKnot = knots[start + 5]
    const leftNumerator = fourthKnot - parameter
    const middleNumerator = fifthKnot - parameter
    const rightNumerator = sixthKnot - parameter
    // A zero difference selects the following pole, as in the general reduction.
    const left = weight(leftNumerator, fourthKnot - firstKnot)
    const middle = weight(middleNumerator, fifthKnot - secondKnot)
    const right = weight(rightNumerator, sixthKnot - thirdKnot)
    const innerLeft = weight(leftNumerator, fourthKnot - secondKnot)
    const innerRight = weight(middleNumerator, fifthKnot - thirdKnot)
    const last = weight(leftNumerator, fourthKnot - thirdKnot)
    const firstPole = poles[first], second = poles[first + 1], third = poles[first + 2], fourth = poles[first + 3]
    // Each third coordinate places a planar pole in z = 0, exactly as `pole[2] ?? 0` does. It is read
    // once through a length guard: a read that can run past the end yields undefined, and V8 then
    // boxes every float64 coordinate loaded at that site, so a planar pole never makes the element
    // read of a spatial pole produce a boxed value. The four reads are written out because the
    // kernel's inlining budget is spent on the six weights, and a returned coordinate is boxed.
    // A number is accepted before the nullish test: comparing a double loaded from a holey array
    // with null or undefined would box it.
    let firstDepth = 0
    if (firstPole.length > 2) {
        const value = firstPole[2]
        if (typeof value === 'number' || (value !== null && value !== undefined)) {
            firstDepth = value
        }
    }
    let secondDepth = 0
    if (second.length > 2) {
        const value = second[2]
        if (typeof value === 'number' || (value !== null && value !== undefined)) {
            secondDepth = value
        }
    }
    let thirdDepth = 0
    if (third.length > 2) {
        const value = third[2]
        if (typeof value === 'number' || (value !== null && value !== undefined)) {
            thirdDepth = value
        }
    }
    let fourthDepth = 0
    if (fourth.length > 2) {
        const value = fourth[2]
        if (typeof value === 'number' || (value !== null && value !== undefined)) {
            fourthDepth = value
        }
    }
    // The three components run the same blends with the interval weights, written out per component.
    // Adding positive zero to each control point coordinate normalizes signed zero before blending.
    let a = firstPole[0] + 0
    let b = second[0] + 0
    let c = third[0] + 0
    let d = fourth[0] + 0
    let ab = a * left + (1 - left) * b
    let bc = b * middle + (1 - middle) * c
    let cd = c * right + (1 - right) * d
    let abc = ab * innerLeft + (1 - innerLeft) * bc
    let bcd = bc * innerRight + (1 - innerRight) * cd
    out[offset] = abc * last + (1 - last) * bcd
    a = firstPole[1] + 0
    b = second[1] + 0
    c = third[1] + 0
    d = fourth[1] + 0
    ab = a * left + (1 - left) * b
    bc = b * middle + (1 - middle) * c
    cd = c * right + (1 - right) * d
    abc = ab * innerLeft + (1 - innerLeft) * bc
    bcd = bc * innerRight + (1 - innerRight) * cd
    out[offset + 1] = abc * last + (1 - last) * bcd
    a = firstDepth + 0
    b = secondDepth + 0
    c = thirdDepth + 0
    d = fourthDepth + 0
    ab = a * left + (1 - left) * b
    bc = b * middle + (1 - middle) * c
    cd = c * right + (1 - right) * d
    abc = ab * innerLeft + (1 - innerLeft) * bc
    bcd = bc * innerRight + (1 - innerRight) * cd
    out[offset + 2] = abc * last + (1 - last) * bcd
}

/**
 * Computes the weight on the left pole in a de Boor blend.
 * @param {number} numerator Difference between the upper knot and evaluation parameter.
 * @param {number} denominator Length of the active blend interval.
 * @returns {number} Left-pole weight, or zero for a collapsed interval.
 */
function weight(numerator, denominator) {
    return denominator === 0 ? 0 : numerator / denominator
}

/**
 * Retains the representation of a private, nonperiodic curve for its producer's
 * synchronous adaptor lifetime, as 3D curve evaluator/B-spline curve span cache do. The
 * caller establishes ownership and handles trim endpoints before invoking point evaluation.
 * The existing span locator and coefficient compiler retain their exact ordered
 * arithmetic, including repeated-knot selection and rational direct division.
 * @param {object} curve Private working curve, inaccessible to caller mutation.
 * @param {function(object, number, number, number): object|null} prepare Existing coefficient resolver.
 * @param {function(object, number): number[]} evaluatePoint Span point evaluation evaluator returning a newly owned Cartesian point.
 * @param {{span: number|null}|null} [adaptorCache=null] Retained span shared with first and second derivatives, or null for a fresh span lookup.
 * @returns {(function(number): number[]|null)|null} point evaluation evaluator, or null for tracing or unsupported geometry.
 */
export function createPrivateCurveCacheEvaluator(curve, prepare, evaluatePoint, adaptorCache = null) {
    const flags = BsplineEvaluationTrace.resolveTraceFlags()
    if (flags.curveCache || flags.isoCache) {
        return null
    }
    const count = curve.controlPoints?.length ?? 0
    const degree = Math.max(0, Math.min(curve.degree, count - 1))
    const knots = curve.knotVector
    if (degree <= 0 || !Array.isArray(knots) || knots.length < 2 * degree + 2) {
        return null
    }
    let previousSpan = null
    let entry = null
    /**
     * Evaluates a point in the selected flat-knot span without sharing output coordinates.
     * @param {number} parameter Adaptor parameter between its exact trim endpoints.
     * @returns {number[]|null} Newly owned Cartesian point or null for an invalid span.
     */
    return (parameter) => {
        const span = adaptorCache
            ? resolveAdaptorCacheSpan(curve, parameter, adaptorCache, degree)
            : BsplineSurfacePolynomial.locateCacheSpan(knots, degree, parameter)
        if (span === null) {
            return null
        }
        if (span !== previousSpan || !entry) {
            entry = prepare(curve, span, degree, count)
            previousSpan = span
        }
        if (!entry) {
            return null
        }
        return evaluatePoint(entry, (parameter - entry.spanStart) / entry.spanLength)
    }
}

/**
 * Evaluates one curve-cache polynomial and its local-parameter derivatives.
 *
 * @param {number} parameter Local span parameter.
 * @param {number} degree Polynomial degree.
 * @param {number} dimension Coefficient dimension.
 * @param {number[]} coefficients Low-to-high polynomial coefficients.
 * @param {number} derivativeOrder Highest derivative order.
 * @returns {number[][]} Derivative values from order 0 upward.
 * @private
 */
export function evaluateBsplineCurveCachePolynomialDerivatives(parameter, degree, dimension, coefficients, derivativeOrder) {
    const maxDerivativeOrder = Math.max(0, Math.min(Number(derivativeOrder) || 0, 3, degree))

    // Specialize the polynomial point and first two derivatives for three coordinates.
    // Keep the same ordered Horner reductions in local scalars; homogeneous
    // conversion and higher derivatives retain the generic dimension loop.
    if (dimension === 3 && maxDerivativeOrder <= 2) {
        if (maxDerivativeOrder === 0) {
            return evaluateXyzPoint(parameter, degree, coefficients)
        }
        if (maxDerivativeOrder === 1) {
            return evaluateXyzFirst(parameter, degree, coefficients)
        }
        return evaluateXyzSecond(parameter, degree, coefficients)
    }

    const value = coefficients.slice(degree * dimension, (degree + 1) * dimension)
    // Allocate only the requested derivative
    // storage. Every returned vector is already owned by this evaluation.
    const firstDerivative = maxDerivativeOrder >= 1 ? new Array(dimension).fill(0) : null
    const secondDerivative = maxDerivativeOrder >= 2 ? new Array(dimension).fill(0) : null
    const thirdDerivative = maxDerivativeOrder >= 3 ? new Array(dimension).fill(0) : null

    for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
        const coefficientOffset = (degree - 1 - degreeIndex) * dimension
        for (let axis = 0; axis < dimension; axis += 1) {
            const currentValue = value[axis]
            if (maxDerivativeOrder >= 3) {
                thirdDerivative[axis] = thirdDerivative[axis] * parameter + secondDerivative[axis] * 3
            }
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivative = firstDerivative[axis]
                secondDerivative[axis] = secondDerivative[axis] * parameter + currentFirstDerivative * 2
                firstDerivative[axis] = currentFirstDerivative * parameter + currentValue
            } else if (maxDerivativeOrder >= 1) {
                firstDerivative[axis] = firstDerivative[axis] * parameter + currentValue
            }
            value[axis] = currentValue * parameter + coefficients[coefficientOffset + axis]
        }
    }

    const results = [value]
    if (maxDerivativeOrder >= 1) {
        results.push(firstDerivative)
    }
    if (maxDerivativeOrder >= 2) {
        results.push(secondDerivative)
    }
    if (maxDerivativeOrder >= 3) {
        results.push(thirdDerivative)
    }
    return results
}

/**
 * Writes the generic-dimension branch of {@link evaluateBsplineCurveCachePolynomialDerivatives}
 * into caller-owned packed storage instead of one owned vector per order.
 *
 * Components are independent in the polynomial evaluation Horner recurrence, so each axis runs the same ordered
 * multiply-add chain in scalars. Order `k` of axis `a` lands at `out[k * dimension + a]`.
 *
 * @param {number} parameter Local span parameter.
 * @param {number} degree Polynomial degree.
 * @param {number} dimension Coefficient dimension.
 * @param {number[]} coefficients Low-to-high polynomial coefficients.
 * @param {number} maxDerivativeOrder Highest derivative order, already clamped to `[0, min(3, degree)]`.
 * @param {number[]} out Storage for `(maxDerivativeOrder + 1) * dimension` values; must not alias `coefficients`.
 * @returns {number[]} `out`, overwritten from index zero.
 * @internal
 */
export function evaluateBsplineCurveCachePolynomialDerivativesInto(parameter, degree, dimension, coefficients, maxDerivativeOrder, out) {
    const leadingOffset = degree * dimension
    for (let axis = 0; axis < dimension; axis += 1) {
        let value = coefficients[leadingOffset + axis]
        let firstDerivative = 0
        let secondDerivative = 0
        let thirdDerivative = 0
        for (let degreeIndex = 0; degreeIndex < degree; degreeIndex += 1) {
            const currentValue = value
            if (maxDerivativeOrder >= 3) {
                thirdDerivative = thirdDerivative * parameter + secondDerivative * 3
            }
            if (maxDerivativeOrder >= 2) {
                const currentFirstDerivative = firstDerivative
                secondDerivative = secondDerivative * parameter + currentFirstDerivative * 2
                firstDerivative = currentFirstDerivative * parameter + currentValue
            } else if (maxDerivativeOrder >= 1) {
                firstDerivative = firstDerivative * parameter + currentValue
            }
            value = currentValue * parameter + coefficients[(degree - 1 - degreeIndex) * dimension + axis]
        }
        out[axis] = value
        if (maxDerivativeOrder >= 1) {
            out[dimension + axis] = firstDerivative
        }
        if (maxDerivativeOrder >= 2) {
            out[2 * dimension + axis] = secondDerivative
        }
        if (maxDerivativeOrder >= 3) {
            out[3 * dimension + axis] = thirdDerivative
        }
    }
    return out
}

/**
 * Evaluates XYZ with Horner's rule.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number} degree Degree used by the operation.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @returns {unknown[][]} XYZ point.
 */
function evaluateXyzPoint(parameter, degree, coefficients) {
    let offset = degree * 3
    let x = coefficients[offset + 0]
    let y = coefficients[offset + 1]
    let z = coefficients[offset + 2]
    for (offset -= 3; offset >= 0; offset -= 3) {
        x = x * parameter + coefficients[offset + 0]
        y = y * parameter + coefficients[offset + 1]
        z = z * parameter + coefficients[offset + 2]
    }
    return [[x, y, z]]
}

/**
 * Evaluates XYZ and its first derivative with Horner's rule.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number} degree Degree used by the operation.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @returns {unknown[][]} XYZ first.
 */
function evaluateXyzFirst(parameter, degree, coefficients) {
    let offset = degree * 3
    let x = coefficients[offset + 0]
    let y = coefficients[offset + 1]
    let z = coefficients[offset + 2]
    let d1x = 0
    let d1y = 0
    let d1z = 0
    for (offset -= 3; offset >= 0; offset -= 3) {
        d1x = d1x * parameter + x
        d1y = d1y * parameter + y
        d1z = d1z * parameter + z
        x = x * parameter + coefficients[offset + 0]
        y = y * parameter + coefficients[offset + 1]
        z = z * parameter + coefficients[offset + 2]
    }
    return [
        [x, y, z],
        [d1x, d1y, d1z]
    ]
}

/**
 * Evaluates XYZ and its first two derivatives with Horner's rule.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {number} degree Degree used by the operation.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @returns {unknown[][]} XYZ second.
 */
function evaluateXyzSecond(parameter, degree, coefficients) {
    let offset = degree * 3
    let x = coefficients[offset + 0]
    let y = coefficients[offset + 1]
    let z = coefficients[offset + 2]
    let d1x = 0
    let d1y = 0
    let d1z = 0
    let d2x = 0
    let d2y = 0
    let d2z = 0
    for (offset -= 3; offset >= 0; offset -= 3) {
        d2x = d2x * parameter + d1x * 2
        d2y = d2y * parameter + d1y * 2
        d2z = d2z * parameter + d1z * 2
        d1x = d1x * parameter + x
        d1y = d1y * parameter + y
        d1z = d1z * parameter + z
        x = x * parameter + coefficients[offset + 0]
        y = y * parameter + coefficients[offset + 1]
        z = z * parameter + coefficients[offset + 2]
    }
    return [
        [x, y, z],
        [d1x, d1y, d1z],
        [d2x, d2y, d2z]
    ]
}
