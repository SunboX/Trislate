import { CachedSurfaceEvaluation } from '../evaluation/surface-evaluation-cache.mjs'
import { BsplineSurfaceBasisCache } from '../evaluation/surface-evaluation-basis-cache.mjs'

// Surface parameter boundary test uses half parameter tolerance for knot lookup.
const KNOT_POSITION_TOLERANCE = 5e-10
// Shared read-only options of the unclamped adaptor evaluations; evaluators only read them.
const UNCLAMPED = Object.freeze({ clampUv: false })

/**
 * Evaluates surface evaluator first and second derivatives, including its boundary-local knot side.
 * @param {object} surface Transferred B-spline support.
 * @param {number[]} uv Surface parameters.
 * @param {number} derivativeOrder Requested derivative order.
 * @param {number[][]} [bounds] Optional surface adaptor bounds.
 * @param {number} [tolerance=0] Boundary snapping tolerance of a trimmed adaptor.
 * @param {number[][]} [activeAxes] Optional distinct active knot arrays.
 * @returns {object|null} Derivative state.
 */
export function evaluateBsplineSurfaceAdaptorDerivativeState(
    surface,
    uv,
    derivativeOrder,
    bounds = [surface.uDomain, surface.vDomain],
    tolerance = 0,
    activeAxes = null
) {
    const uSide = Math.abs(uv[0] - bounds[0][0]) <= tolerance ? 1 : Math.abs(uv[0] - bounds[0][1]) <= tolerance ? -1 : 0
    const vSide = Math.abs(uv[1] - bounds[1][0]) <= tolerance ? 1 : Math.abs(uv[1] - bounds[1][1]) <= tolerance ? -1 : 0
    if (uSide === 0 && vSide === 0) {
        return CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, derivativeOrder, UNCLAMPED)
    }
    const parameters = [
        uSide === 1 ? bounds[0][0] : uSide === -1 ? bounds[0][1] : uv[0],
        vSide === 1 ? bounds[1][0] : vSide === -1 ? bounds[1][1] : uv[1]
    ]
    // U knot span lookup/V interval lookup normalize periodic parameters before searching knot spans.
    const uParameter = surface.uPeriodic ? BsplineSurfaceBasisCache.normalizePeriodicParameter(parameters[0], surface.uDomain) : parameters[0]
    const vParameter = surface.vPeriodic ? BsplineSurfaceBasisCache.normalizePeriodicParameter(parameters[1], surface.vDomain) : parameters[1]
    const uSpan = locateBoundarySpan(surface.uKnotVector, surface.uDegree, uParameter, uSide, activeAxes?.[0])
    const vSpan = locateBoundarySpan(surface.vKnotVector, surface.vDegree, vParameter, vSide, activeAxes?.[1])
    if (uSpan === undefined && vSpan === undefined) {
        return CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, derivativeOrder, UNCLAMPED)
    }
    return CachedSurfaceEvaluation.evaluateLocalDerivativeState(surface, parameters, {
        clampUv: false,
        derivativeOrder,
        uSpan,
        vSpan
    })
}

/**
 * Writes {@link evaluateBsplineSurfaceAdaptorDerivativeState} of the untrimmed adaptor into packed storage.
 * Interior parameters take the packed B-spline surface patch cache evaluation directly. A parameter exactly on a surface
 * bound instead copies the one-sided first or second derivatives from that boundary.
 * @param {object} surface Transferred B-spline support.
 * @param {number[]} uv Surface parameters, read before anything is written.
 * @param {number} derivativeOrder Requested derivative order.
 * @param {import('../evaluation/types.mjs').PackedDerivativeState} out Destination for the state.
 * @returns {boolean} Whether a state was written; false exactly where the owning variant returns null.
 */
export function evaluateBsplineSurfaceAdaptorDerivativeStateInto(surface, uv, derivativeOrder, out) {
    const u = uv[0]
    const v = uv[1]
    const uDomain = surface.uDomain
    const vDomain = surface.vDomain
    // The owning variant's side test with the surface bounds and zero tolerance.
    const interior =
        !(Math.abs(u - uDomain[0]) <= 0) &&
        !(Math.abs(u - uDomain[1]) <= 0) &&
        !(Math.abs(v - vDomain[0]) <= 0) &&
        !(Math.abs(v - vDomain[1]) <= 0)
    if (interior) {
        return CachedSurfaceEvaluation.evaluateCachedDerivativeStateInto(surface, uv, derivativeOrder, UNCLAMPED, out)
    }
    const state = evaluateBsplineSurfaceAdaptorDerivativeState(surface, uv, derivativeOrder)
    if (!state) {
        return false
    }
    copyDerivativeState(state, out)
    return true
}

/**
 * Copies an owned derivative state into packed storage. A vector the evaluator omits for a lower
 * order is stored as zeros; consumers of that order do not read it.
 * @param {{point: number[], tangentU?: number[], tangentV?: number[], secondU?: number[], crossDerivative?: number[], secondV?: number[]}} state Evaluated state.
 * @param {import('../evaluation/types.mjs').PackedDerivativeState} out Destination for the state.
 * @returns {void}
 */
export function copyDerivativeState(state, out) {
    writeVector(state.point, out, 0)
    writeVector(state.tangentU, out, 3)
    writeVector(state.tangentV, out, 6)
    writeVector(state.secondU, out, 9)
    writeVector(state.crossDerivative, out, 12)
    writeVector(state.secondV, out, 15)
}

/**
 * Writes one optional XYZ vector of a derivative state.
 * @param {number[]|undefined} vector Owned vector, or undefined when the evaluator omitted it.
 * @param {import('../evaluation/types.mjs').PackedDerivativeState} out Packed state.
 * @param {number} offset Index of the vector's X component.
 * @returns {void}
 */
function writeVector(vector, out, offset) {
    if (vector) {
        out[offset] = vector[0]
        out[offset + 1] = vector[1]
        out[offset + 2] = vector[2]
    } else {
        out[offset] = 0
        out[offset + 1] = 0
        out[offset + 2] = 0
    }
}

/**
 * Locates the active knot and side without constructing a distinct-knot array.
 * @param {number[]} vector Flat knot vector, including periodic extension knots.
 * @param {number} degree Surface degree on this axis.
 * @param {number} parameter Snapped support parameter.
 * @param {number} side Surface-boundary side, or zero in the interior.
 * @param {number[]|undefined} knots Precomputed distinct active knots, when available.
 * @returns {number|undefined} Flat-vector span, or undefined when no knot is close.
 */
function locateBoundarySpan(vector, degree, parameter, side, knots) {
    const first = knots ? 0 : degree
    const last = knots ? knots.length - 1 : vector.length - degree - 1
    const values = knots ?? vector
    if (last < first) {
        return undefined
    }
    let index = -1
    // The solver gives endpoint knots priority, then advances past all nearby
    // interior knots (surface knot interval lookup along U / V interval lookup).
    if (Math.abs(values[first] - parameter) <= KNOT_POSITION_TOLERANCE) {
        index = first
    } else if (Math.abs(values[last] - parameter) <= KNOT_POSITION_TOLERANCE) {
        index = last
    } else {
        for (let candidate = last - 1; candidate > first; candidate -= 1) {
            if (Math.abs(values[candidate] - parameter) <= KNOT_POSITION_TOLERANCE) {
                index = candidate
                break
            }
        }
    }
    if (index < 0) {
        return undefined
    }
    const knot = values[index]
    if (side === -1 || knot === values[last]) {
        while (index > first && values[index] === knot) {
            index -= 1
        }
    }
    return vector.lastIndexOf(values[index])
}
