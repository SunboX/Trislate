import { CachedSurfaceEvaluation } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { ParameterCorrespondence } from './correspondence-distribution.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { evaluateBsplineSurfaceAdaptorDerivativeState } from '../../../../brep/surfaces/bspline/adaptors/surface-adaptor-state.mjs'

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
