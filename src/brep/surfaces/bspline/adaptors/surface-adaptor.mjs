import { resolveSurfaceCacheSpans, resolveSurfaceCacheSpansAt } from '../evaluation/surface-evaluation-context.mjs'
import { BsplineCurve } from '../curves/curve-and-descriptors.mjs'
import { LineRevolutionGeometry } from '../../analytic/adaptors/revolution-parameters.mjs'
import { StepMeshingScope } from '../../../transfer/step-meshing-scope.mjs'
import { Vector3 } from '../../../placement/vector3-utils.mjs'
import { regularNormalFromSurfaceTangents } from '../../analytic/evaluation/surface-sample.mjs'
import { CurveGeometry } from '../../analytic/vector-utils.mjs'
import { CachedSurfaceEvaluation } from '../evaluation/surface-evaluation-cache.mjs'
import { BsplineSurfaceBasisCache } from '../evaluation/surface-evaluation-basis-cache.mjs'

/**
 * Retains only point evaluation span state and coefficients for one surface adaptor.
 * A short edge validation pass needs neither basis/derivative caches nor
 * projection/iso workspaces. Each validation owns an independent instance.
 */
export class SurfacePointAdaptorContext {
    // Match the general evaluator's bounded polynomial retention policy. The limit
    // controls scratch storage only; evicted coefficients are rebuilt identically.
    static #POLYNOMIAL_ENTRY_LIMIT = 256

    #surface
    #spans = null
    #polynomials = new Map()
    #entryCount = 0

    /**
     * Creates one independent point-only surface adaptor.
     * @param {object} surface Read-only support during the synchronous validation.
     */
    constructor(surface) {
        this.#surface = surface
    }

    /**
     * Resolves this adaptor only for its own supporting surface.
     * @param {object} surface Requested support.
     * @returns {SurfacePointAdaptorContext|null} Point state or no context for a different surface.
     */
    resolveSurface(surface) {
        return surface === this.#surface ? this : null
    }

    /**
     * Applies the same curve span cache parameters validity history as the general context.
     * @param {number} u Normalized U parameter.
     * @param {number} v Normalized V parameter.
     * @returns {number[]} Flat-knot span pair.
     */
    resolveAdaptorSpans(u, v) {
        this.#spans = resolveSurfaceCacheSpans(this.#surface, u, v, this.#spans)
        return this.#spans
    }

    /**
     * Advances the same span history as {@link SurfacePointAdaptorContext#resolveAdaptorSpans}
     * for U and V read from packed storage, so neither double crosses the call boxed.
     * @param {Float64Array} parameters Normalized U at index 0 and V at index 1.
     * @returns {number[]} Flat-knot span pair.
     */
    resolveAdaptorSpansAt(parameters) {
        this.#spans = resolveSurfaceCacheSpansAt(this.#surface, parameters, this.#spans)
        return this.#spans
    }

    /**
     * Reads exact coefficients without changing scalar adaptor span state.
     * @param {number} uSpan U interval.
     * @param {number} vSpan V interval.
     * @returns {object|undefined} Prepared coefficient block.
     */
    getPolynomialEntry(uSpan, vSpan) {
        return this.#polynomials.get(uSpan)?.get(vSpan)
    }

    /**
     * Retains one exact immutable span polynomial within the scratch allowance.
     * @param {number} uSpan U interval.
     * @param {number} vSpan V interval.
     * @param {object} entry Prepared coefficient block.
     * @returns {void}
     */
    setPolynomialEntry(uSpan, vSpan, entry) {
        let entries = this.#polynomials.get(uSpan)
        if (entries?.has(vSpan)) {
            entries.set(vSpan, entry)
            return
        }
        if (this.#entryCount >= SurfacePointAdaptorContext.#POLYNOMIAL_ENTRY_LIMIT) {
            this.clearPolynomialEntries()
            entries = undefined
        }
        if (!entries) {
            this.#polynomials.set(uSpan, (entries = new Map()))
        }
        entries.set(vSpan, entry)
        this.#entryCount++
    }

    /**
     * Drops coefficient blocks without resetting the adaptor's span history.
     * @returns {void}
     */
    clearPolynomialEntries() {
        this.#polynomials.clear()
        this.#entryCount = 0
    }
}

// Basis-curve point of evaluateBsplineExtrusionAdaptorPoint, consumed before it returns.
const basisPoint = [0.5, 0.5, 0.5]

/**
 * Evaluates a B-spline extrusion through its basis curve adaptor.
 * The raw surface and surface grid evaluator use different curve evaluators.
 * @param {object} surface Transferred B-spline extrusion.
 * @param {number[]} uv Surface parameters.
 * @returns {number[]} Independently mutable point.
 */
export function evaluateBsplineExtrusionAdaptorPoint(surface, uv) {
    // The basis point is read immediately, so its cached interior is written into module storage.
    const point = BsplineCurve.writeAdaptorPoint(surface.basisCurve, uv[0], surface.basisCurve.domain, null, basisPoint, 0)
    return [
        point[0] + uv[1] * surface.extrusionVector[0],
        point[1] + uv[1] * surface.extrusionVector[1],
        point[2] + uv[1] * surface.extrusionVector[2]
    ]
}

/**
 * Evaluates the extrusion using first and second derivatives from the basis curve, retaining the
 * adaptor's own natural trim bounds when periodic parameters wrap to endpoints.
 * @param {object} surface Transferred B-spline extrusion.
 * @param {number[]} uv Surface parameters.
 * @param {number} [order=2] Derivative order.
 * @returns {object} Independently mutable point and derivative vectors.
 */
export function evaluateBsplineExtrusionAdaptorDerivativeState(surface, uv, order = 2) {
    const derivatives = BsplineCurve.evaluateDerivatives(surface.basisCurve, uv[0], order, {
        clampParameter: false,
        adaptorBounds: surface.basisCurve.domain
    })
    return {
        point: [
            derivatives[0][0] + uv[1] * surface.extrusionVector[0],
            derivatives[0][1] + uv[1] * surface.extrusionVector[1],
            derivatives[0][2] + uv[1] * surface.extrusionVector[2]
        ],
        tangentU: derivatives[1],
        tangentV: surface.extrusionVector.slice(),
        secondU: derivatives[2],
        secondV: [0, 0, 0],
        crossDerivative: [0, 0, 0]
    }
}

/** Evaluates a revolved B-spline profile and its differential geometry. */
export class BsplineRevolution {
    /**
     * Revolves a point obtained from the cached basis curve.
     * @param {object} surface Support surface descriptor for this operation with `basisCurve`.
     * @param {[number, number]} uv Rotation angle and meridian parameter on the revolved surface.
     * @returns {number[]} XYZ point after revolving the evaluated meridian point through U.
     */
    static evaluateParametricPosition(surface, [u, v]) {
        // Geometric analysis extends open meridian bounds before point-to-surface extrema search builds its
        // seed grid. The adaptor extrapolates its cached polynomial there.
        // Clamping the parameter would change the selected root seed.
        const point = BsplineCurve.evaluateAdaptorPoint(surface.basisCurve, v, surface.basisCurve.domain)
        return LineRevolutionGeometry.rotateRevolutionPoint(surface, point, u)
    }

    /**
     * Prepares position probes for grid edges on an unobserved working surface.
     * Each angular grid edge keeps V constant. Rotate the same basis
     * point for every U on that edge. The initial grid samples use a different evaluation path.
     * @param {object} surface Working surface of revolution with a B-spline meridian.
     * @param {number[]} parameters Meridian samples of this extrema grid.
     * @param {object|null} source Original STEP support that produced the working surface.
     * @returns {(function(number[]): number[])|null} Point evaluator for this scan, or null for ordinary mutable inputs.
     */
    static prepareExtremaProbes(surface, parameters, source) {
        const state = source && StepMeshingScope.getUnobservedGeometryState(source)
        if (!state) {
            return null
        }
        const meridians = new Map(parameters.map((parameter) => [parameter, null]))
        const rotate = LineRevolutionGeometry.preparePointRotation(surface)
        return (uv) => {
            const [u, v] = uv
            if (StepMeshingScope.getUnobservedGeometryState(source) !== state) {
                return BsplineRevolution.evaluateParametricPosition(surface, uv)
            }
            // Map merges signed zeros. Keep a negative-zero or nonfinite query on its original arithmetic path.
            const retained = !Object.is(v, -0) && Number.isFinite(v) ? meridians.get(v) : undefined
            const point = retained ?? BsplineCurve.evaluateAdaptorPoint(surface.basisCurve, v, surface.basisCurve.domain)
            if (retained === null) {
                meridians.set(v, point)
            }
            return rotate(point, u)
        }
    }

    /**
     * Applies first- and second-order evaluation of a surface of revolution through the basis adaptor.
     * @param {object} surface Transferred revolution support.
     * @param {number[]} uv Angular and meridian parameters.
     * @param {number} [order=2] Adaptor derivative order.
     * @param {[number, number]} uv Rotation angle and meridian parameter for the requested derivatives.
     * @returns {object} Independent point and derivative vectors.
     */
    static evaluateOrderedDerivativeState(surface, [u, v], order = 2) {
        const derivatives = BsplineCurve.evaluateDerivatives(surface.basisCurve, v, order, {
            clampParameter: false,
            adaptorBounds: surface.basisCurve.domain
        })
        return BsplineRevolution.#calculateRevolutionDerivatives(surface, u, derivatives)
    }

    /**
     * Computes the normal that the angular refinement compares at a node of a revolved face.
     * A profile sweeps no area on its axis. There is no tangent around the axis, and the surface beside the tip of a cone faces every
     * direction. Any normal assumed for such a point would divide each link that ends there again and again.
     * @param {object} surface Working revolution of a B-spline, a line or a conic.
     * @param {[number, number]} uv Rotation angle and meridian parameter of the node.
     * @returns {number[]|null} Regular unit normal, or null at a singularity.
     */
    static evaluateRegularNormal(surface, [u, v]) {
        const { tangentU, tangentV } = BsplineRevolution.#calculateRevolutionDerivatives(
            surface,
            u,
            CurveGeometry.evaluateFirstDerivative(surface.basisCurve, v)
        )
        return regularNormalFromSurfaceTangents(tangentU, tangentV)
    }

    /**
     * Applies first- and second-order evaluation of a surface of revolution to derivatives from the caller's basis evaluator.
     * @param {object} surface Support surface descriptor for this operation with `origin`, `zAxis`.
     * @param {number} u U coordinate in the surface parameter space.
     * @param {number[][]} derivatives Derivatives used by the operation.
     * @returns {{ point: unknown[], tangentU: number[], tangentV: number[] }} Value.
     */
    static #calculateRevolutionDerivatives(surface, u, derivatives) {
        const radial = derivatives[0].map((value, axis) => value - surface.origin[axis])
        const direction = surface.zAxis
        const rotation = LineRevolutionGeometry.buildRevolutionRotation(surface, u)
        /**
         * vector transformation multiplies the rotation matrix without point translation.
         * @param {number[]} vector Direction or displacement components used by the computation.
         * @returns {number[]} Value.
         */
        const rotateVector = (vector) => rotation.matrix.map((row) => Vector3.dot(row, vector))
        let tangentU = Vector3.cross(direction, radial)
        // First-order evaluation and second-order evaluation suppress angular derivatives at points on the rotation axis.
        if (Vector3.dot(tangentU, tangentU) < 1e-7 * 1e-7) {
            tangentU = [0, 0, 0]
        }
        const state = {
            point: rotation.matrix.map((row, axis) => Vector3.dot(row, derivatives[0]) + rotation.translation[axis]),
            tangentU: rotateVector(tangentU),
            tangentV: rotateVector(derivatives[1])
        }
        if (derivatives.length === 2) {
            return state
        }
        const axial = Vector3.dot(direction, radial)
        return {
            ...state,
            secondU: rotateVector(radial.map((value, axis) => axial * direction[axis] - value)),
            secondV: rotateVector(derivatives[2]),
            crossDerivative: rotateVector(Vector3.cross(direction, derivatives[1]))
        }
    }
}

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

const workingSurfaces = new WeakMap()

/**
 * Retains a B-spline control net after STEP unit transfer.
 * Scaling poles before iso extraction or cached point evaluation preserves arithmetic.
 * @param {object} surface Immutable B-spline descriptor in document units.
 * @param {number} scale Source-to-working-coordinate length factor.
 * @returns {object} Original descriptor at unit scale, or its cached scaled net.
 */
export function resolveOrderedWorkingBsplineSurface(surface, scale) {
    if (!Number.isFinite(scale) || scale === 1) {
        return surface
    }
    let cached = workingSurfaces.get(surface)
    if (!cached || cached.scale !== scale) {
        cached = {
            scale,
            surface: StepMeshingScope.recordWorkingSurface(surface, {
                ...surface,
                controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((component) => component * scale)))
            })
        }
        workingSurfaces.set(surface, cached)
    }
    return cached.surface
}
