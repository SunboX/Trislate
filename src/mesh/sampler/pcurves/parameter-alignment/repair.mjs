import { PcurveBandMatrix } from '../../bspline/projected-pcurves/interpolation-band-matrix.mjs'
import {
    ParameterCorrespondence,
    projectAnalyticCurvePoint,
    sharedParameterSurfacePoint,
    sharedParameterSurfaceAdaptor
} from './correspondence.mjs'
import { BsplineCurveProjection } from '../../../../brep/surfaces/bspline/projection/curve-projection.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { C1CurveApproximation } from '../ellipse-pcurves.mjs'
import { WirePcurveSupport } from '../wire-pcurves.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'

/**
 * Builds parameter correspondence interpolation's scalar change-of-variable cubic.
 * The correspondence stations supply the interior knots and value constraints;
 * duplicate endpoint parameters carry the independently computed tangent ratios.
 * @param {{parameter3d: number, parameter2d: number}[]} samples Increasing correspondence stations, including both endpoints.
 * @param {number[]} tangents First and last derivative of the parameter map.
 * @returns {object|null} Scalar B-spline descriptor, or a singular interpolation system.
 */
export function interpolateSharedParameterMap(samples, tangents) {
    if (samples.length < 2 || tangents.length !== 2) {
        return null
    }
    const first = samples[0]
    const last = samples.at(-1)
    const poleCount = samples.length + 2
    const parameters = [first.parameter3d, ...samples.map((sample) => sample.parameter3d), last.parameter3d]
    const contactOrders = Array(poleCount).fill(0)
    contactOrders[1] = contactOrders[poleCount - 2] = 1
    const knots = [
        ...Array(4).fill(first.parameter3d),
        ...samples.slice(1, -1).map((sample) => sample.parameter3d),
        ...Array(4).fill(last.parameter3d)
    ]
    const values = [
        first.parameter2d,
        tangents[0],
        ...samples.slice(1, -1).map((sample) => sample.parameter2d),
        tangents[1],
        last.parameter2d
    ]
    const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(poleCount, 3, knots, parameters, contactOrders, 3, 3)
    if (!matrix.length || !PcurveBandMatrix.factorBandMatrix(matrix, 3, 3)) {
        return null
    }
    const poles = PcurveBandMatrix.solveBandSystem(matrix, 3, 3, values)
    return {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: poles.map((value) => [value, 0, 0]),
        knotVector: knots,
        weights: null,
        domain: [first.parameter3d, last.parameter3d]
    }
}

/**
 * Evaluates the scalar map with B-spline evaluation's basis-dot arithmetic.
 * This overload differs from geometry evaluation's polynomial cache and from the
 * local-pole De Boor evaluator, including when only point evaluation is requested.
 * @param {object} map Cubic scalar map descriptor.
 * @param {number} parameter 3D-curve parameter.
 * @param {number} [derivativeOrder=0] Highest derivative, zero or one.
 * @returns {number[]|null} Value and requested derivative, or a singular basis.
 */
export function evaluateSharedParameterMap(map, parameter, derivativeOrder = 0) {
    const basis = PcurveBandMatrix.evaluateBsplineBasis(
        derivativeOrder,
        map.degree + 1,
        map.knotVector,
        parameter,
        map.controlPoints.length
    )
    if (!basis) {
        return null
    }
    return basis.rows.map((row) => {
        let value = 0
        for (let i = 0; i <= map.degree; i += 1) {
            value += map.controlPoints[basis.firstNonZeroIndex + i][0] * row[i]
        }
        return value
    })
}

/**
 * Applies pcurve parameter consistency check's monotonicity and geometric deviation gates.
 * @param {object} curve 3D B-spline adaptor.
 * @param {number[]} domain2d Physical pcurve range.
 * @param {(parameter:number)=>number[]} evaluateOnSurface Lifted adaptor point evaluation.
 * @param {object[]} samples Current parameter correspondence stations.
 * @param {object} map Interpolated scalar change of variable.
 * @param {number} tolerance Current geometric threshold.
 * @param {number} previousTolerance Previous iteration's checked deviation.
 * @returns {{accepted:boolean,tolerance:number}} Check result.
 */
export function checkSharedParameterMap(curve, domain2d, evaluateOnSurface, samples, map, tolerance, previousTolerance) {
    const first = samples[0].parameter3d,
        last = samples.at(-1).parameter3d
    const lower = Math.max(3 * first - 2 * last, domain2d[0])
    const upper = Math.min(3 * last - 2 * first, domain2d[1])
    const count = 2 * samples.length
    const inverse = 1 / count
    let previous = lower
    let maximum = 0
    for (let i = 0; i <= count; i += 1) {
        const fraction = inverse * i
        const parameter3d = first * (1 - fraction) + last * fraction
        const parameter2d = evaluateSharedParameterMap(map, parameter3d)?.[0]
        if (!Number.isFinite(parameter2d) || parameter2d < previous || parameter2d > upper) {
            return { accepted: false, tolerance: 2e100 } // Finite sentinel above every acceptable tolerance.
        }
        previous = parameter2d
        maximum = Math.max(maximum, squaredDistance(ParameterCorrespondence.evaluateAdaptorCurvePoint(curve, parameter3d), evaluateOnSurface(parameter2d)))
    }
    const measured = Math.sqrt(maximum)
    for (let i = 1; i < map.controlPoints.length; i += 1) {
        if (map.controlPoints[i - 1][0] > map.controlPoints[i][0]) {
            return { accepted: false, tolerance: measured }
        }
    }
    return { accepted: measured <= tolerance || measured > 0.8 * previousTolerance, tolerance: measured }
}

/**
 * Applies control point count increase's midpoint map test and bounded local projection.
 * Its fixed 1000-slot workspace and parameter-separation gate are limits of the interpolation routine,
 * independent of any desired vertex, triangle or repaired-pole count.
 * @param {object} curve 3D B-spline adaptor.
 * @param {(parameter:number)=>number[]} evaluateOnSurface Lifted adaptor point evaluation.
 * @param {object[]} samples Current correspondence stations.
 * @param {object} map Current scalar map.
 * @param {number} tolerance Working tolerance.
 * @param {number} bestSquaredTolerance Retained best geometric tolerance squared.
 * @returns {object} Updated correspondence state and growth flag.
 */
export function increaseParameterCorrespondences(curve, evaluateOnSurface, samples, map, tolerance, bestSquaredTolerance) {
    const intervalCount = samples.length - 1
    // The solver first targets only non-monotone map intervals. If that cannot
    // grow a valid distribution, it retries every interval from the original
    // stations. The second pass can use the final reserved workspace slot.
    for (const selective of [true, false]) {
        const next = []
        for (let i = 0; i < intervalCount; i += 1) {
            const first = samples[i],
                last = samples[i + 1]
            next.push(first)
            if (intervalCount - i + next.length === 1000) {
                continue
            }
            const middle3d = 0.5 * (first.parameter3d + last.parameter3d)
            if (selective) {
                const evaluated = evaluateSharedParameterMap(map, middle3d)?.[0]
                if (evaluated >= first.parameter2d && evaluated <= last.parameter2d) {
                    continue
                }
            }
            const middle2d = 0.5 * (first.parameter2d + last.parameter2d)
            const point = evaluateOnSurface(middle2d)
            const local =
                curve.type === 'bspline_curve'
                    ? BsplineCurveProjection.solveGeometricCurveLocalRoot(curve, point, middle3d, curve.domain, tolerance, curve.domain)
                    : projectAnalyticCurvePoint(curve, point, middle3d, curve.domain)
            if (local) {
                bestSquaredTolerance = Math.max(bestSquaredTolerance, local.distance)
            }
            const parameter = local?.parameter ?? ParameterCorrespondence.projectOrderedPoint(curve, point, middle3d, tolerance)
            if (parameter !== null && parameter > first.parameter3d + 1e-9 && parameter < last.parameter3d - 1e-9) {
                next.push({ parameter3d: parameter, parameter2d: middle2d })
            }
        }
        const changed = next.length !== intervalCount
        if (changed && (!selective || next.length < 999)) {
            return { changed: true, samples: [...next, samples.at(-1)], bestSquaredTolerance }
        }
    }
    return { changed: false, samples, bestSquaredTolerance }
}

/**
 * Evaluates squared 3D distance in its original component order.
 * @param {number[]|undefined} a First sequence in the calculation.
 * @param {number[]} b Second sequence in the calculation.
 * @returns {number} Value.
 */
function squaredDistance(a, b) {
    const delta = a.map((value, i) => value - b[i])
    return Vector3.dot(delta, delta)
}

/**
 * Applies piecewise polynomial approximation for independent scalar C1 subspaces.
 * Interval bisection visits the left interval first and retains pending right
 * intervals in the same segment budget. Polynomial to control point conversion then
 * interpolates the piecewise power polynomials at Schoenberg stations.
 * @param {number[]} domain Physical source interval.
 * @param {(parameter: number, derivative: number) => number[]} evaluate Composed pcurve evaluator.
 * @param {number[]} tolerances Independent U/V resolutions.
 * @param {number} maximumDegree Polynomial degree limit.
 * @param {number} maximumSegments Interval workspace limit.
 * @param {{onInterval?: (record: object) => void}} [options={}] Optional diagnostic observer.
 * @returns {object|null} B-spline approximation or an invalid/singular interval.
 */
export function approximateSharedParameterCurve(domain, evaluate, tolerances, maximumDegree, maximumSegments, options = {}) {
    if (maximumSegments < 1 || Math.abs(domain[1] - domain[0]) < 1e-9) {
        return null
    }
    const boundaries = domain.slice()
    const intervals = []
    let index = 0
    let wasCut = false
    while (index < boundaries.length - 1) {
        const first = boundaries[index]
        const last = boundaries[index + 1]
        const polynomial = C1CurveApproximation.approximateC1Polynomial(first, last, evaluate, tolerances, maximumDegree, wasCut ? 3 : 0)
        options.onInterval?.({ first, last, ...polynomial })
        if (polynomial.maximumErrors.some((error, axis) => error > tolerances[axis]) &&
            boundaries.length - 1 < maximumSegments && Math.abs(last - first) >= 2e-8) {
            // Interval bisection: lgmin = 10 * parameter tolerance.
            boundaries.splice(index + 1, 0, (first + last) / 2)
            wasCut = true
            continue
        }
        intervals.push(polynomial)
        index += 1
    }
    // Adaptive approximation forces at least degree one before polynomial conversion.
    const degree = Math.max(1, ...intervals.map((interval) => interval.degree))
    const multiplicities = [degree + 1]
    for (let i = 1; i < intervals.length; i += 1) {
        const left = intervals[i - 1]
        const right = intervals[i]
        const leftDerivative = evaluatePowerDerivative(left.powerCoefficients, 1)
        const rightDerivative = evaluatePowerDerivative(right.powerCoefficients, -1)
        const leftSpan = boundaries[i] - boundaries[i - 1]
        const rightSpan = boundaries[i + 1] - boundaries[i]
        // Conversion setup's PRO18577 guard and scalar continuity error test.
        const leftFactor = Math.abs(leftSpan) < 1e-5 ? 0 : 2 / leftSpan
        const rightFactor = Math.abs(rightSpan) < 1e-5 ? 0 : 2 / rightSpan
        let continuous = true
        for (let axis = 0; axis < tolerances.length && continuous; axis += 1) {
            const difference = Math.abs(leftDerivative[axis] * leftFactor - rightDerivative[axis] * rightFactor)
            const mean = Math.abs(leftDerivative[axis] * leftFactor + rightDerivative[axis] * rightFactor)
            if (difference > mean * 1e-9 &&
                (difference * leftSpan > tolerances[axis] * 0.01 || difference * rightSpan > tolerances[axis] * 0.01)) {
                continuous = false
            }
        }
        multiplicities.push(degree - (continuous ? 1 : 0))
    }
    multiplicities.push(degree + 1)
    const knotVector = boundaries.flatMap((value, i) => Array(multiplicities[i]).fill(value))
    const poleCount = knotVector.length - degree - 1
    const parameters = Array.from({ length: poleCount }, (unused, i) => {
        let value = 0
        for (let offset = 1; offset <= degree; offset += 1) {
            value += knotVector[i + offset]
        }
        return value * (1 / degree)
    })
    let intervalIndex = 0
    const points = parameters.map((parameter) => {
        while (parameter >= boundaries[intervalIndex + 1] && intervalIndex < intervals.length - 1) {
            intervalIndex += 1
        }
        let normalized = parameter - boundaries[intervalIndex]
        normalized /= boundaries[intervalIndex + 1] - boundaries[intervalIndex]
        normalized = (1 - normalized) * -1 + normalized
        return evaluatePower(intervals[intervalIndex].powerCoefficients, normalized)
    })
    const matrix = PcurveBandMatrix.buildInterpolationBandMatrix(
        poleCount, degree, knotVector, parameters, Array(poleCount).fill(0), degree, degree
    )
    if (!matrix.length || !PcurveBandMatrix.factorBandMatrix(matrix, degree, degree)) {
        return null
    }
    const coordinates = tolerances.map((unused, axis) =>
        PcurveBandMatrix.solveBandSystem(matrix, degree, degree, points.map((point) => point[axis]))
    )
    return {
        type: 'bspline_curve', degree, knotVector, weights: null, domain: domain.slice(),
        controlPoints: points.map((unused, i) => coordinates.map((axis) => axis[i])),
        knots: boundaries, multiplicities
    }
}

/**
 * Evaluates polynomial value evaluation's ordered Horner loop.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {unknown} Value produced by the current power.
 */
function evaluatePower(coefficients, parameter) {
    const result = coefficients.at(-1).slice()
    for (let i = coefficients.length - 2; i >= 0; i -= 1) {
        for (let axis = 0; axis < result.length; axis += 1) {
            result[axis] = result[axis] * parameter + coefficients[i][axis]
        }
    }
    return result
}

/**
 * Evaluates polynomial evaluation's simultaneous position and tangent Horner recurrence at an interval end.
 * @param {number[]} coefficients Coefficients used by the operation.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {unknown} Value produced by the current power derivative.
 */
function evaluatePowerDerivative(coefficients, parameter) {
    const point = coefficients.at(-1).slice()
    const derivative = Array(point.length).fill(0)
    for (let i = coefficients.length - 2; i >= 0; i -= 1) {
        for (let axis = 0; axis < point.length; axis += 1) {
            derivative[axis] = derivative[axis] * parameter + point[axis]
            point[axis] = point[axis] * parameter + coefficients[i][axis]
        }
    }
    return derivative
}

/** Reconciles B-spline edge and pcurve parameterization. */
export class ParameterAlignment {
    /**
     * Applies pcurve parameter alignment for a retained C1 B-spline pcurve on a cylinder or B-spline support.
     * Both descriptors must carry their physical adaptor ranges and working
     * coordinates. Unsupported global extrema or C0 approximation returns null.
     * @param {object} curve Working-unit 3D curve adaptor.
     * @param {object} surface Working-unit surface.
     * @param {object} pcurve Retained pcurve with its physical edge range.
     * @param {number} tolerance Shape-healing precision.
     * @param {{onStage?: (record:object)=>void}} [options={}] Optional diagnostic observer.
     * @param {object|null} [evaluationContext=null] Surface adaptor owned by this private repair.
     * @returns {object|null} Repair state, or an unsupported repair branch.
     */
    static alignBsplineParameters(curve, surface, pcurve, tolerance, options = {}, evaluationContext = null) {
        if (!['bspline_curve', 'circle'].includes(curve?.type) || pcurve?.type !== 'bspline_curve' || !['bspline_surface', 'cylinder'].includes(surface?.type)) {
            return null
        }
        // Pcurve reparameterization reuses the surface evaluator for the original curve and
        // for each replacement 2D curve loaded into the same curve-on-surface evaluator.
        const evaluation = evaluationContext ? { clampUv: false, evaluationContext } : { clampUv: false }
        const originalPoint = ParameterAlignment.#liftedPoint(surface, pcurve, evaluation)
        const c1Intervals = ParameterAlignment.#continuityIntervals(pcurve)
        const distribution = ParameterCorrespondence.collectCorrespondences(curve, pcurve.domain, originalPoint, tolerance, { c1Intervals })
        if (!distribution) {
            return null
        }
        if (distribution.sharedParameter) {
            return { curve: pcurve, sharedParameter: true, done: true, toleranceReached: ParameterAlignment.#computeTolerance(curve, originalPoint) }
        }
        // Adaptive approximation's C0 polynomial basis is a separate algorithm.
        if (c1Intervals || pcurve.degree < 2) {
            return null
        }
        const adaptor = sharedParameterSurfaceAdaptor(surface, pcurve)
        if (!adaptor) {
            return null
        }
        const tangents = ParameterCorrespondence.computeTangents(curve, adaptor.derivative)
        if (!tangents) {
            return null
        }
        let samples = distribution.samples
        let bestSquaredTolerance = tolerance * tolerance
        let previousTolerance = 2e100 // Finite sentinel above every acceptable tolerance.
        let map
        while (true) {
            map = interpolateSharedParameterMap(samples, tangents)
            if (!map) {
                return null
            }
            const checked = checkSharedParameterMap(
                curve, pcurve.domain, originalPoint, samples, map, Math.sqrt(bestSquaredTolerance), previousTolerance
            )
            previousTolerance = checked.tolerance
            options.onStage?.({ stage: 'map', samples, tangents, map, checked, bestSquaredTolerance })
            if (checked.accepted) {
                const approximation = ParameterAlignment.#approximateMappedCurve(surface, pcurve, map, Math.sqrt(bestSquaredTolerance), 1000)
                if (!approximation) {
                    return null
                }
                const measured = ParameterAlignment.#computeTolerance(curve, ParameterAlignment.#liftedPoint(surface, approximation, evaluation))
                options.onStage?.({ stage: 'approximation', mode: 'checked', curve: approximation, toleranceReached: measured })
                // Pcurve parameter alignment tolerates a 250-fold discrete-error excess.
                if (measured < 250 * Math.sqrt(bestSquaredTolerance)) {
                    return { curve: approximation, sharedParameter: false, done: true, toleranceReached: measured }
                }
                if (samples.length - 1 >= 999) {
                    break
                }
            }
            const increased = increaseParameterCorrespondences(
                curve, originalPoint, samples, map, tolerance, bestSquaredTolerance
            )
            if (!increased.changed) {
                break
            }
            samples = increased.samples
            bestSquaredTolerance = increased.bestSquaredTolerance
        }
        const originalTolerance = ParameterAlignment.#computeTolerance(curve, originalPoint)
        const approximation = ParameterAlignment.#approximateMappedCurve(surface, pcurve, map, Math.sqrt(bestSquaredTolerance), 40)
        if (!approximation) {
            return null
        }
        const measured = ParameterAlignment.#computeTolerance(curve, ParameterAlignment.#liftedPoint(surface, approximation, evaluation))
        options.onStage?.({ stage: 'approximation', mode: 'fallback', curve: approximation, toleranceReached: measured })
        return {
            curve: measured < originalTolerance ? approximation : pcurve,
            sharedParameter: false,
            done: true,
            toleranceReached: Math.min(originalTolerance, measured)
        }
    }

    /**
     * Composes the scalar map with the original pcurve and applies U/V resolutions.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `domain`.
     * @param {object} map Input map supplying `domain`.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @param {number} maximumSegments Maximum segments used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #approximateMappedCurve(surface, pcurve, map, tolerance, maximumSegments) {
        /**
         * Evaluates reparameterized curve evaluator's actual point evaluation or first derivative.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {unknown} derivative Derivative used by the operation.
         * @returns {number[]} Value.
         */
        const evaluate = (parameter, derivative) => {
            const values = evaluateSharedParameterMap(map, parameter, derivative)
            if (!derivative) {
                return ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurve, values[0]).slice(0, 2)
            }
            return BsplineCurve.evaluateDerivatives(pcurve, values[0], 1, { clampParameter: false, adaptorBounds: pcurve.domain })[1]
                .slice(0, 2)
                .map((value) => value * values[1])
        }
        return approximateSharedParameterCurve(map.domain, evaluate, [
            WirePcurveSupport.resolvePcurveResolution(surface, 0, tolerance),
            WirePcurveSupport.resolvePcurveResolution(surface, 1, tolerance)
        ], 11, maximumSegments)
    }

    /**
     * Creates the point evaluation callback for a newly built approximation.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {{ clampUv: boolean, evaluationContext: unknown }|{ clampUv: boolean, evaluationContext?: undefined }} evaluation Evaluation used by the operation.
     * @returns {(parameter: unknown) => number[]|null} Value, or null when unavailable.
     */
    static #liftedPoint(surface, pcurve, evaluation) {
        return (parameter) => sharedParameterSurfacePoint(surface, ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurve, parameter), evaluation)
    }

    /**
     * Applies achieved tolerance calculation's 44 weighted stations and 5 percent geometric margin.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {(parameter: unknown) => number[]|null} pointOnSurface Point on surface used by the operation.
     * @returns {number} Tolerance.
     */
    static #computeTolerance(curve, pointOnSurface) {
        let maximumSquaredDistance = 0
        for (let i = 0; i <= 44; i += 1) {
            const fraction = i / 44
            const parameter = curve.domain[0] * (1 - fraction) + curve.domain[1] * fraction
            const point = ParameterCorrespondence.evaluateAdaptorCurvePoint(curve, parameter)
            const lifted = pointOnSurface(parameter)
            const delta = point.map((value, axis) => value - lifted[axis])
            maximumSquaredDistance = Math.max(maximumSquaredDistance, delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2])
        }
        return Math.max(1.05 * Math.sqrt(maximumSquaredDistance), 1e-7)
    }

    /**
     * Reads adaptor C1 breaks when the retained pcurve has a C0 internal knot.
     * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `domain`, `knotVector`, `degree`.
     * @returns {unknown[]|undefined} Value, or undefined when unavailable.
     */
    static #continuityIntervals(pcurve) {
        const counts = new Map()
        for (const knot of pcurve.knotVector) {
            counts.set(knot, (counts.get(knot) ?? 0) + 1)
        }
        // Natural end knots bound B-spline continuity intervals even if a
        // reparameterized adaptor endpoint differs from one by a rounded ULP.
        const firstKnot = pcurve.knotVector[pcurve.degree]
        const lastKnot = pcurve.knotVector[pcurve.controlPoints.length]
        const breaks = [...counts].filter(([knot, count]) =>
            knot > pcurve.domain[0] && knot < pcurve.domain[1] && count >= pcurve.degree &&
            (pcurve.periodic || (knot > firstKnot && knot < lastKnot))
        ).map(([knot]) => knot)
        return breaks.length ? [pcurve.domain[0], ...breaks, pcurve.domain[1]] : undefined
    }
}
