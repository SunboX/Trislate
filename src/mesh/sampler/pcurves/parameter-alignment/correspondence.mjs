import { CircularCurveParameters } from '../../../../brep/curves/curve-projection.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { Vector3 } from '../../../../brep/placement/vector3-utils.mjs'
import { adjustPeriodicParameterRange } from '../../../../brep/curves/curve-transfer.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineCurveProjection } from '../../../../brep/surfaces/bspline/projection/curve-projection.mjs'
import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { evaluateBsplineSurfaceAdaptorDerivativeState } from '../../../../brep/surfaces/bspline/adaptors/surface-adaptor.mjs'
import { AnalyticSurfacePosition } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { WirePcurveSupport } from '../wire-pcurves.mjs'

/**
 * Evaluates an analytic curve through analytic curve evaluation's second derivative arithmetic.
 * @param {object} curve Analytic curve.
 * @param {number} parameter Curve parameter.
 * @returns {number[][]|null} Point and two derivatives, or null for unsupported curves.
 */
function evaluateAnalyticCurveDerivatives(curve, parameter) {
    if (curve?.type !== 'circle' && curve?.type !== 'ellipse') {
        return null
    }
    const cosine = Trigonometry.cos(parameter)
    const sine = Trigonometry.sin(parameter)
    const major = curve.type === 'circle' ? curve.radius : curve.majorRadius
    const minor = curve.type === 'circle' ? curve.radius : curve.minorRadius
    const x = major * cosine
    const y = minor * sine
    const dx = -major * sine
    const dy = minor * cosine
    return [
        curve.origin.map((value, axis) => x * curve.xAxis[axis] + y * curve.yAxis[axis] + value),
        curve.origin.map((unused, axis) => dx * curve.xAxis[axis] + dy * curve.yAxis[axis]),
        curve.origin.map((unused, axis) => -x * curve.xAxis[axis] - y * curve.yAxis[axis])
    ]
}

/**
 * Applies local curve distance search's analytic extrema selection for a circle.
 * Analytic point-to-curve distance extrema enumerates both extrema with linear tolerance, then
 * Interval-based point-to-curve extremum search selects the one whose parameter is closest to the seed.
 * @param {object} curve Analytic curve.
 * @param {number[]} point Query point in working units.
 * @param {number} seed Initial parameter.
 * @param {number[]} domain Allowed increasing parameter range.
 * @returns {{parameter: number, point: number[], distance: number}|null} Selected extremum and squared distance.
 */
export function projectAnalyticCurvePoint(curve, point, seed, domain) {
    if (curve.type === 'circle') {
        const angle = CircularCurveParameters.projectPointAngle(curve, point, 1e-7)
        if (angle === null) {
            return null
        }
        const angleTolerance = 1e-7 / curve.radius
        const period = 2 * Math.PI
        let selected = null
        for (const raw of [angle, angle + Math.PI]) {
            let parameter = adjustPeriodicParameterRange([domain[0], raw], [domain[0], domain[0] + period], angleTolerance)[1]
            if (Math.abs(parameter - period - domain[0]) < angleTolerance) {
                parameter = domain[0]
            }
            if (!(domain[0] - parameter < angleTolerance && parameter - domain[1] < angleTolerance)) {
                continue
            }
            if (selected === null || Math.abs(parameter - seed) <= Math.abs(selected - seed)) {
                selected = parameter
            }
        }
        if (selected === null) {
            return null
        }
        const projected = evaluateAnalyticCurveDerivatives(curve, selected)[0]
        const delta = projected.map((value, index) => value - point[index])
        return { parameter: selected, point: projected, distance: Vector3.dot(delta, delta) }
    }
    return null
}

/** Projects and samples correspondences for same-parameter fitting. */
export class ParameterCorrespondence {
    static #SAMPLE_COUNT = 22
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Applies pcurve parameter alignment's initial distribution and parameter agreement check.
     * The lifted curve callback must evaluate its actual adaptor point evaluation, including its
     * retained pcurve and physical range. Missing global-extrema fallback returns
     * null rather than accepting an unverified parameter correspondence.
     * @param {object} curve3d B-spline adaptor descriptor with its physical domain.
     * @param {number[]} domain2d Physical pcurve adaptor range.
     * @param {(parameter: number) => number[]} evaluateOnSurface Lifted-curve point evaluation.
     * @param {number} tolerance Working geometric tolerance.
     * @param {{c1Intervals?: number[]}} [options={}] C1 intervals when the pcurve has C0 knots.
     * @returns {object|null} Correspondences and same-parameter check, or an unsupported global projection.
     */
    static collectCorrespondences(curve3d, domain2d, evaluateOnSurface, tolerance, options = {}) {
        if (!['bspline_curve', 'circle', 'ellipse'].includes(curve3d?.type) || !curve3d.domain || domain2d.length !== 2 || !(tolerance > 0)) {
            return null
        }
        const domain3d = curve3d.domain
        const source = ParameterCorrespondence.#initialDistribution(domain3d, domain2d, options.c1Intervals)
        if (!source) {
            return null
        }
        const first = { parameter3d: domain3d[0], parameter2d: domain2d[0] }
        const last = { parameter3d: domain3d[1], parameter2d: domain2d[1] }
        let maximumSquaredDeviation = Math.max(
            ...[first, last].map((sample) =>
                ParameterCorrespondence.#squaredDistance(evaluateOnSurface(sample.parameter2d), ParameterCorrespondence.evaluateAdaptorCurvePoint(curve3d, sample.parameter3d))
            )
        )
        let sharedParameter = true
        let previousParameter = domain3d[0]
        let initialParameter = 0
        let previousProjectionSucceeded = false
        const result = [first]
        for (const sample of source.slice(1, -1)) {
            const point = evaluateOnSurface(sample.parameter2d)
            const distance = ParameterCorrespondence.#squaredDistance(point, ParameterCorrespondence.evaluateAdaptorCurvePoint(curve3d, sample.parameter3d))
            if (distance <= tolerance * tolerance && sample.parameter3d > result.at(-1).parameter3d + ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                maximumSquaredDeviation = Math.max(maximumSquaredDeviation, distance)
                initialParameter = previousParameter = sample.parameter3d
                result.push({ ...sample })
                continue
            }
            if (!previousProjectionSucceeded) {
                initialParameter = sample.parameter3d
            }
            previousProjectionSucceeded = false
            sharedParameter = false
            const local =
                curve3d.type === 'bspline_curve'
                    ? BsplineCurveProjection.solveGeometricCurveLocalRoot(curve3d, point, initialParameter, domain3d, tolerance, domain3d)
                    : projectAnalyticCurvePoint(curve3d, point, initialParameter, domain3d)
            const projected = local?.parameter ?? ParameterCorrespondence.projectOrderedPoint(curve3d, point, initialParameter, tolerance)
            if (
                projected === null ||
                projected <= previousParameter + ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE ||
                projected >= domain3d[1] - ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE
            ) {
                // Next invokes point-to-curve distance extrema over the complete range. Its
                // result cannot be substituted by a sampled or nearest-UV guess.
                return null
            }
            previousProjectionSucceeded = true
            initialParameter = previousParameter = projected
            result.push({ parameter3d: projected, parameter2d: sample.parameter2d })
        }
        result.push(last)
        return { sharedParameter, samples: result, maximumSquaredDeviation }
    }

    /**
     * Uses 3D curve evaluator's local position evaluation endpoints and polynomial-cache interior point evaluation.
     * @param {object} curve Curve descriptor with the parameterization used by this operation.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]|undefined} Adaptor curve point, or undefined when unavailable.
     */
    static evaluateAdaptorCurvePoint(curve, parameter) {
        return curve.type === 'bspline_curve' ? BsplineCurve.evaluateAdaptorPoint(curve, parameter) : evaluateAnalyticCurveDerivatives(curve, parameter)?.[0]
    }

    /**
     * Computes pcurve parameter alignment's endpoint speed ratios.
     * @param {object} curve 3D B-spline adaptor.
     * @param {(parameter:number)=>number[]} evaluateOnSurfaceDerivative Lifted adaptor first derivative, including endpoint surface trimming.
     * @returns {number[]|null} First/last parameter-map tangents, or a degenerate lifted derivative.
     */
    static computeTangents(curve, evaluateOnSurfaceDerivative) {
        const tangents = []
        for (const parameter of curve.domain) {
            const derivative = curve.type === 'bspline_curve' ? BsplineCurve.evaluateDerivatives(curve, parameter, 1, { clampParameter: false, adaptorBounds: curve.domain })[1] : evaluateAnalyticCurveDerivatives(curve, parameter)?.[1]
            const lifted = evaluateOnSurfaceDerivative(parameter)
            if (!lifted || !derivative) {
                return null
            }
            const magnitude = Math.sqrt(Vector3.dot(lifted, lifted))
            if (!(magnitude > 1e-12)) {
                return null // A vanishing lifted tangent cannot define a parameter ratio.
            }
            tangents.push(Math.sqrt(Vector3.dot(derivative, derivative)) / magnitude)
        }
        return tangents
    }

    /**
     * Applies pcurve parameter alignment's bounded 30-iteration projection fallback.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number} seed Seed used by the operation.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {number|null} Value produced by the current same parameter point.
     */
    static projectOrderedPoint(curve, point, seed, tolerance) {
        let parameter = seed
        for (let iteration = 0; iteration <= 30; iteration += 1) {
            const [position, first, second] =
                curve.type === 'bspline_curve'
                    ? BsplineCurve.evaluateDerivatives(curve, parameter, 2, {
                          clampParameter: false,
                          adaptorBounds: curve.domain
                      })
                    : evaluateAnalyticCurveDerivatives(curve, parameter)
            const vector = point.map((value, i) => value - position[i])
            const value = Vector3.dot(vector, first)
            if (Math.abs(value) < tolerance * Math.sqrt(Vector3.dot(first, first))) {
                return parameter
            }
            const derivative = Vector3.dot(vector, second) - Vector3.dot(first, first)
            if (Math.abs(derivative) > 1e-12) {
                parameter -= value / derivative
            }
            parameter = Math.min(Math.max(parameter, curve.domain[0]), curve.domain[1])
        }
        return null
    }

    /**
     * Builds the uniform distribution, then merges C1 intervals when required.
     * @param {number[]} domain3d Domain3d used by the operation.
     * @param {number[]} domain2d Domain2d used by the operation.
     * @param {number[]|undefined} c1Intervals C1 intervals used by the operation.
     * @returns {({ parameter3d: unknown, parameter2d: unknown }|undefined)[]|null} Value, or null when unavailable.
     */
    static #initialDistribution(domain3d, domain2d, c1Intervals) {
        const step3d = (domain3d[1] - domain3d[0]) / ParameterCorrespondence.#SAMPLE_COUNT
        const step2d = (domain2d[1] - domain2d[0]) / ParameterCorrespondence.#SAMPLE_COUNT
        let parameter3d = domain3d[0],
            parameter2d = domain2d[0]
        const samples = []
        for (let i = 0; i < ParameterCorrespondence.#SAMPLE_COUNT; i += 1) {
            samples.push({ parameter3d, parameter2d })
            parameter3d += step3d
            parameter2d += step2d
        }
        samples.push({ parameter3d: domain3d[1], parameter2d: domain2d[1] })
        if (!c1Intervals) {
            return samples
        }
        let interval = 0
        let lastInterval = c1Intervals.length - 1
        while (interval < c1Intervals.length && c1Intervals[interval] <= domain3d[0] + ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
            interval += 1
        }
        while (lastInterval >= 0 && c1Intervals[lastInterval] >= domain3d[1] - ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
            lastInterval -= 1
        }
        let uniform = 1
        const parameters = [domain3d[0]]
        while (interval <= lastInterval || (uniform < ParameterCorrespondence.#SAMPLE_COUNT && interval < c1Intervals.length)) {
            if (c1Intervals[interval] < samples[uniform].parameter2d) {
                parameters.push(c1Intervals[interval])
                if (samples[uniform].parameter2d - c1Intervals[interval] <= ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                    uniform = Math.min(uniform + 1, ParameterCorrespondence.#SAMPLE_COUNT)
                }
                interval += 1
            } else {
                if (c1Intervals[interval] - samples[uniform].parameter2d > ParameterCorrespondence.#PARAMETRIC_COINCIDENCE_TOLERANCE) {
                    parameters.push(samples[uniform].parameter2d)
                }
                uniform += 1
            }
        }
        // Pcurve parameter alignment's fixed intermediate arrays contain 1000 slots;
        // its C0 distribution reserves the last one for the final endpoint.
        if (parameters.length > 999) {
            return null
        }
        return [samples[0], ...parameters.slice(1).map((parameter) => ({ parameter3d: parameter, parameter2d: parameter })), samples.at(-1)]
    }

    /**
     * Evaluates squared 3D distance.
     * @param {number[]} a First sequence in the calculation.
     * @param {number[]|undefined} b Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squaredDistance(a, b) {
        const delta = a.map((value, i) => value - b[i])
        return Vector3.dot(delta, delta)
    }
}

 // Parameter correspondence sample count, shared with checkshape.

/**
 * Unclamped surface point evaluation options shared by every evaluation in this module. The surface
 * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
 * @type {Readonly<{clampUv: false}>}
 */
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

// Surface span selection at the curve endpoints and surface parameter boundary test.
const TRIM_TOLERANCE = 1e-10
// Interval selection, bound lookup and Hunt use parameter tolerance / 10.
const LOCATE_TOLERANCE = 1e-11

/**
 * Creates the B-spline branch of curve-on-surface evaluator's position and tangent callbacks.
 * Endpoint surface adaptors are trimmed toward the pcurve tangent before first derivative;
 * their knot-side choice must survive even when the endpoint is slightly
 * outside a natural bound. Ordinary point evaluation continues to use the original cache.
 * @param {object} surface Working-unit surface.
 * @param {object} pcurve Retained B-spline or line pcurve with its physical adaptor domain.
 * @returns {{point: Function, derivative: Function, state: Function}|null} Point and derivative evaluators, or null for unsupported endpoint trimming.
 */
export function createBsplineOnSurfaceAdaptor(surface, pcurve) {
    if (surface?.type !== 'bspline_surface' || !['bspline_curve', 'line'].includes(pcurve?.type)) {
        return null
    }
    /**
     * Computes derivatives for B-spline on surface adaptor.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} order Order used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    const derivatives = (parameter, order) =>
        pcurve.type === 'line'
            ? [pcurve.origin.map((value, axis) => value + parameter * pcurve.direction[axis]), pcurve.direction, [0, 0]]
            : BsplineCurve.evaluateDerivatives(pcurve, parameter, order, { clampParameter: false, adaptorBounds: pcurve.domain })
    const axes = [activeKnots(surface.uKnotVector, surface.uDegree), activeKnots(surface.vKnotVector, surface.vDegree)]
    const endpoints = pcurve.domain.map((parameter, i) => {
        const [uv, tangent] = derivatives(parameter, 1)
        const direction = tangent.map((value) => (i === 0 ? value : -value))
        if (Math.hypot(direction[0], direction[1]) <= LOCATE_TOLERANCE) {
            return axes.map((knots) => [knots[0], knots.at(-1)])
        }
        const bounds = axes.map((knots, axis) => locatePartCoordinate(knots, uv[axis], direction[axis]))
        // Coordinate interval lookup chooses the side of a knot using the other coordinate's
        // tangent when this coordinate is stationary at the knot.
        for (let axis = 0; axis < 2; axis += 1) {
            if (bounds[axis] === null && bounds[1 - axis] !== null && Math.abs(direction[1 - axis]) > LOCATE_TOLERANCE) {
                const knots = axes[axis]
                const knot = knots.findIndex((value) => Math.abs(value - uv[axis]) < LOCATE_TOLERANCE)
                if (knot >= 0) {
                    const span = direction[1 - axis] > 0 ? Math.min(knot, knots.length - 2) : Math.max(knot - 1, 0)
                    bounds[axis] = [knots[span], knots[span + 1]]
                }
            }
        }
        if (bounds.some((bound) => bound === null)) {
            return null
        }
        return bounds
    })
    if (endpoints.some((endpoint) => endpoint === null)) {
        return null
    }
    /**
     * Evaluates adaptor first and second derivatives with its surface-boundary patch selection.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} [order=1] Order used by the operation.
     * @returns {{ point: unknown, d1: unknown, d2?: undefined }|{ point: unknown, d1: unknown, d2: unknown }|null} Value, or null when unavailable.
     */
    function state(parameter, order = 1) {
        const [uv, tangent, second = [0, 0]] = derivatives(parameter, order)
        const endpoint =
            Math.abs(parameter - pcurve.domain[0]) < TRIM_TOLERANCE ? 0 : Math.abs(parameter - pcurve.domain[1]) < TRIM_TOLERANCE ? 1 : -1
        const bounds = endpoint >= 0 ? endpoints[endpoint] : axes.map((knots) => [knots[0], knots.at(-1)])
        const tolerance = endpoint >= 0 ? TRIM_TOLERANCE : 0
        const evaluated = evaluateBsplineSurfaceAdaptorDerivativeState(surface, uv, order, bounds, tolerance, axes)
        if (!evaluated) {
            return null
        }
        const d1 = evaluated.tangentU.map((value, axis) => tangent[0] * value + tangent[1] * evaluated.tangentV[axis])
        if (order === 1) {
            return { point: evaluated.point, d1 }
        }
        const mixed = evaluated.tangentU.map(
            (value, axis) =>
                second[0] * value + second[1] * evaluated.tangentV[axis] + 2 * tangent[0] * tangent[1] * evaluated.crossDerivative[axis]
        )
        const d2 = evaluated.secondU.map(
            (value, axis) => tangent[0] * tangent[0] * value + tangent[1] * tangent[1] * evaluated.secondV[axis] + mixed[axis]
        )
        return { point: evaluated.point, d1, d2 }
    }
    return {
        /**
         * Evaluates the original pcurve and surface adaptor point evaluation.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number[]|null} Value, or null when unavailable.
         */
        point(parameter) {
            const uv = pcurve.type === 'line' ? derivatives(parameter, 0)[0] : ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurve, parameter)
            return CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, UNCLAMPED_SURFACE_VALUE)
        },
        /**
         * Evaluates the lifted first derivative through the actual trimmed endpoint adaptor.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{}|null} Value produced by the current operation.
         */
        derivative(parameter) {
            return state(parameter, 1)?.d1 ?? null
        },
        state
    }
}

/**
 * Reads the distinct active knot interval, excluding periodic extension knots.
 * @param {object} vector Direction or displacement components used by the computation.
 * @param {number} degree Degree used by the operation.
 * @returns {number[]} Value.
 */
function activeKnots(vector, degree) {
    return [...new Set(vector.slice(degree, vector.length - degree))]
}

/**
 * Applies coordinate lookup's nondegenerate tangent bounds and outside-domain cases.
 * A zero tangent at a knot returns null for coordinate interval lookup's cross-axis decision.
 * @param {number[]} knots Input knots supplying `findIndex`.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @param {unknown} tangent Tangent used by the operation.
 * @returns {null|number[]} Value produced by the current operation.
 */
function locatePartCoordinate(knots, parameter, tangent) {
    const index = knots.findIndex((value) => Math.abs(value - parameter) <= LOCATE_TOLERANCE)
    if (index >= 0) {
        if (Math.abs(tangent) <= LOCATE_TOLERANCE) {
            return null
        }
        const span = Math.max(0, Math.min(knots.length - 2, index - (tangent < 0 ? 1 : 0)))
        return [knots[span], knots[span + 1]]
    }
    if (parameter < knots[0]) {
        return knots.slice(0, 2)
    }
    if (parameter > knots.at(-1)) {
        return knots.slice(-2)
    }
    const span = knots.findIndex((value, i) => value < parameter && knots[i + 1] > parameter)
    if (span < 0) {
        return null
    }
    if (Math.abs(tangent) > LOCATE_TOLERANCE) {
        return tangent > 0 ? [parameter, knots[span + 1]] : [knots[span], parameter]
    }
    return [knots[span], knots[span + 1]]
}

/**
 * Evaluates the selected surface evaluator on its original working support.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {number[]|undefined} uv Point in the support surface’s UV parameter space.
 * @param {{ clampUv: boolean }} evaluation Evaluation used by the operation.
 * @returns {number[]|null} Value, or null when unavailable.
 */
export function sharedParameterSurfacePoint(surface, uv, evaluation) {
    return surface.type === 'bspline_surface'
        ? CachedSurfaceEvaluation.evaluateCachedPoint(surface, uv, evaluation)
        : AnalyticSurfacePosition.evaluateCylinderPosition(surface, uv[0], uv[1])
}

/**
 * Evaluates curve-on-surface tangent evaluation on the retained support.
 * @param {object} surface Support surface descriptor for this operation with `radius`, `zAxis`, `xAxis`.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `domain`.
 * @returns {{ point: Function, derivative: Function, state: Function }|{ derivative(parameter: unknown): unknown }|null} Value, or null when unavailable.
 */
export function sharedParameterSurfaceAdaptor(surface, pcurve) {
    if (surface.type === 'bspline_surface') {
        return createBsplineOnSurfaceAdaptor(surface, pcurve)
    }
    if (surface.type !== 'cylinder') {
        return null
    }
    return {
        /**
         * Matches first-order cylinder evaluation then curve-on-surface tangent evaluation.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {unknown} Value produced by the current operation.
         */
        derivative(parameter) {
            const [uv, tangent] = BsplineCurve.evaluateDerivatives(pcurve, parameter, 1, {
                clampParameter: false,
                adaptorBounds: pcurve.domain
            })
            const [sine, cosine] = Trigonometry.sinCos(uv[0])
            const a1 = surface.radius * cosine
            const a2 = surface.radius * sine
            return surface.zAxis.map((v, axis) => tangent[0] * (-a2 * surface.xAxis[axis] + a1 * surface.yAxis[axis]) + tangent[1] * v)
        }
    }
}

/**
 * Applies edge parameter alignment and edge repair's original/copy comparison.
 * The boundary construction estimate and geometric analysis validation use different station
 * arithmetic and margins; neither can be replaced by the approximation bound.
 * @param {object} curve Working-unit 3D adaptor.
 * @param {object} surface Working-unit support.
 * @param {object} original Retained original pcurve adaptor.
 * @param {object} repaired pcurve parameter alignment result.
 * @returns {object} Retained pcurve and validated working tolerance.
 */
export function selectSharedParameterCurve(curve, surface, original, repaired) {
    const originalDeviation = validateDeviation(curve, surface, original)
    if (!repaired?.done || repaired.sharedParameter) {
        return { curve: original, tolerance: originalDeviation }
    }
    const error = estimateOriginalError(curve, surface, original)
    const candidate = repaired.toleranceReached <= error ? repaired.curve : original
    const candidateTolerance = Math.max(repaired.toleranceReached, validateDeviation(curve, surface, candidate), 1e-7)
    return candidateTolerance < originalDeviation
        ? { curve: candidate, tolerance: candidateTolerance }
        : { curve: original, tolerance: originalDeviation }
}

/**
 * Applies edge validation's same-parameter 22-interval check and tolerance update.
 * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
 * @returns {number} Value.
 */
function validateDeviation(curve, surface, pcurve) {
    let maximum = 0
    for (let i = 0; i <= 22; i += 1) {
        const parameter = ((22 - i) * curve.domain[0] + i * curve.domain[1]) / 22
        maximum = Math.max(maximum, squaredDeviation(curve, surface, pcurve, parameter))
    }
    return Math.sqrt(maximum) * 1.00001
}

/**
 * Applies edge tolerance calculation's natural-domain guards, outlier rule and 1.5 margin.
 * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
 * @param {object} surface Support surface descriptor for this operation with `uDomain`, `vDomain`, `uPeriodic`.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
 * @returns {number} Value.
 */
function estimateOriginalError(curve, surface, pcurve) {
    const bounds = [surface.uDomain, surface.vDomain]
    const derivatives = [0, 1].map((axis) => 1 / WirePcurveSupport.resolvePcurveResolution(surface, axis, 1))
    const distances = []
    let outsideError = -1
    for (let i = 0; i <= 22; i += 1) {
        const fraction = i / 22
        const parameter = curve.domain[0] * (1 - fraction) + curve.domain[1] * fraction
        const uv = ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurve, parameter)
        let outside = false
        for (let axis = 0; axis < 2; axis += 1) {
            if (axis === 0 ? surface.uPeriodic : surface.vPeriodic) {
                continue
            }
            const [first, last] = bounds[axis]
            const margin = 0.01 * (last - first)
            if (uv[axis] < first - margin || uv[axis] > last + margin) {
                outsideError = Math.max(outsideError, derivatives[axis] * Math.max(first - uv[axis], uv[axis] - last))
                outside = true
                break
            }
        }
        if (!outside) {
            distances.push(squaredDeviation(curve, surface, pcurve, parameter))
        }
    }
    let distance = Math.sqrt(Math.max(0, ...distances))
    if (outsideError > distance) {
        return outsideError
    }
    const small = distances.filter((value) => value > 0 && value < 1)
    const large = distances.filter((value) => value >= 1)
    const percent = small.length > large.length && large.length ? Math.trunc(100 * large.length / (small.length + large.length)) : 0
    if (percent > 0 && percent < 10) {
        distance = Math.sqrt(Math.max(0, ...small))
    }
    return Math.max(1.5 * distance, 1e-7)
}

/**
 * Evaluates the curve/support squared distance with traversal ordered arithmetic.
 * @param {object} curve Curve descriptor with the parameterization used by this operation.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates.
 * @param {number} parameter Parameter on the input curve, in its own parameterization.
 * @returns {number} Value.
 */
function squaredDeviation(curve, surface, pcurve, parameter) {
    const point = ParameterCorrespondence.evaluateAdaptorCurvePoint(curve, parameter)
    const lifted = sharedParameterSurfacePoint(surface, ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurve, parameter), UNCLAMPED_SURFACE_VALUE)
    const delta = point.map((value, axis) => value - lifted[axis])
    return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]
}
