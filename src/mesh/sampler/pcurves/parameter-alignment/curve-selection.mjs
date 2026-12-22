import { WirePcurveSupport } from '../wire-support.mjs'
import { ParameterCorrespondence } from './correspondence-distribution.mjs'
import { sharedParameterSurfacePoint } from './working-surface.mjs'

/**
 * Unclamped surface point evaluation options shared by every evaluation in this module. The surface
 * evaluators only read `clampUv`, so one frozen record replaces a per-call literal.
 * @type {Readonly<{clampUv: false}>}
 */
const UNCLAMPED_SURFACE_VALUE = Object.freeze({ clampUv: false })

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
