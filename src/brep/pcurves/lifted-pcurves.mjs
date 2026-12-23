import { resolveAdaptorCacheSpan } from '../surfaces/bspline/adaptors/adaptor-boundary-state.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { BsplineCurveSpanEntries } from '../surfaces/bspline/curves/curve-spans.mjs'
import { Trigonometry } from '../surfaces/analytic/numeric/elementary-functions.mjs'
import { AdaptorCurveProjection, CurveExtremaRoots } from '../curves/curve-projection.mjs'
import { StepMeshingScope } from '../transfer/step-meshing-scope.mjs'
import { BsplineCurveProjection } from '../surfaces/bspline/projection/curve-projection.mjs'
import { TangentialDeflection } from '../../mesh/sampler/bspline/rails/tangential-deflection.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'
import { BsplineSurfaceResolution } from '../../mesh/sampler/bspline/grids/surface-resolution.mjs'
import { CachedSurfaceEvaluation } from '../surfaces/bspline/evaluation/surface-evaluation-cache.mjs'
import { createBsplineOnSurfaceAdaptor } from '../../mesh/sampler/pcurves/parameter-alignment/correspondence.mjs'
import { withBsplineSurfaceEvaluationContext } from '../surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/**
 * Evaluates a private B-spline pcurve on a cylinder or cone without
 * allocating a vector per query. The extrema search of one edge reads thousands of first derivative states.
 *
 * Positions and tangents of polynomial spans strictly inside the trim stay in packed storage. Every
 * other query (the exact trim limits, which require one-sided local evaluation, rational spans and
 * second derivatives) belongs to {@link RuledPcurveAdaptor.read} and the caller's ordinary dispatch.
 * Both routes select the span from one retained 2D curve evaluator cache, in query order.
 */
export class RuledPcurveAdaptor {
    #curve
    #degree
    #count
    #first
    #last
    #cache
    #interior
    #span = -1
    #polynomial = null
    #cylinder
    // Stores the X, Y and Z axes of the coordinate frame followed by the origin.
    #frame = new Float64Array(12)
    // Radius, cosine and sine of the semi-angle.
    #shape = new Float64Array(3)
    #sinCos = new Float64Array(2)
    // Position at 0..2 and first derivative at 3..5 of the last packed query.
    #state = new Float64Array(6)

    /**
     * Prepares an adaptor, or returns null when the ordinary evaluator must serve the curve.
     * @param {object} curve Private B-spline pcurve in working coordinates; its knots and poles stay unchanged for the adaptor's lifetime.
     * @param {{type: 'cylinder'|'cone', origin: number[], xAxis: number[], yAxis: number[], zAxis: number[], radius: number, semiAngle?: number}} surface Ruled support in working units.
     * @returns {RuledPcurveAdaptor|null} Adaptor for one synchronous projection, or null for periodic, malformed or traced curves.
     */
    static create(curve, surface) {
        const cache = { span: null }
        const interior = BsplineCurve.createInteriorDerivativeAdaptor(curve, curve.domain, cache)
        return interior ? new RuledPcurveAdaptor(curve, surface, interior, cache) : null
    }

    /**
     * Copies the support frame and the curve's fixed basis data.
     * @param {object} curve Curve accepted by `BsplineCurve.createInteriorDerivativeAdaptor`.
     * @param {object} surface Cylinder or cone in working units.
     * @param {(parameter: number, order: number) => number[][]|null} interior Allocating derivative reader that shares `cache`.
     * @param {{span: number|null}} cache Span retained by this adaptor.
     */
    constructor(curve, surface, interior, cache) {
        this.#curve = curve
        this.#count = curve.controlPoints.length
        this.#degree = Math.min(curve.degree, this.#count - 1)
        this.#first = curve.domain[0]
        this.#last = curve.domain[1]
        this.#cache = cache
        this.#interior = interior
        this.#cylinder = surface.type === 'cylinder'
        for (let axis = 0; axis < 3; axis += 1) {
            this.#frame[axis] = surface.xAxis[axis]
            this.#frame[3 + axis] = surface.yAxis[axis]
            this.#frame[6 + axis] = surface.zAxis[axis]
            this.#frame[9 + axis] = surface.origin[axis]
        }
        this.#shape[0] = surface.radius
        this.#shape[1] = this.#cylinder ? 1 : Trigonometry.cos(surface.semiAngle)
        this.#shape[2] = this.#cylinder ? 0 : Trigonometry.sin(surface.semiAngle)
    }

    /**
     * Reads owned pcurve derivatives through the same retained span.
     * @param {number} parameter Pcurve parameter.
     * @param {number} order Highest derivative order.
     * @returns {number[][]|null} UV position and derivatives, or null at the trim limits.
     */
    read(parameter, order) {
        return this.#interior(parameter, order)
    }

    /**
     * Evaluates the 3D position on the surface.
     * @param {number} parameter Pcurve parameter.
     * @returns {number[]|null} Newly owned position, or null when the ordinary evaluator must serve the query.
     */
    point(parameter) {
        if (!this.#select(parameter)) {
            return null
        }
        const { spanStart, spanLength, coefficients } = this.#polynomial
        const local = (parameter - spanStart) / spanLength
        // Use Horner evaluation in XYZ order. The pcurve has no third coordinate.
        let offset = this.#degree * 3
        let u = coefficients[offset]
        let v = coefficients[offset + 1]
        for (offset -= 3; offset >= 0; offset -= 3) {
            u = u * local + coefficients[offset]
            v = v * local + coefficients[offset + 1]
        }
        const frame = this.#frame
        const pair = this.#sinCos
        Trigonometry.sinCosInto(u, pair, 0)
        const radius = this.#cylinder ? this.#shape[0] : this.#shape[0] + v * this.#shape[2]
        const a1 = radius * pair[1]
        const a2 = radius * pair[0]
        const a3 = v * this.#shape[1]
        return [
            a1 * frame[0] + a2 * frame[3] + a3 * frame[6] + frame[9],
            a1 * frame[1] + a2 * frame[4] + a3 * frame[7] + frame[10],
            a1 * frame[2] + a2 * frame[5] + a3 * frame[8] + frame[11]
        ]
    }

    /**
     * Updates the packed state with the tangent at one parameter.
     * @param {number} parameter Pcurve parameter.
     * @returns {boolean} Whether {@link RuledPcurveAdaptor.distanceDerivative} can read the state; false leaves the query to the ordinary evaluator.
     */
    moveTo(parameter) {
        if (!this.#select(parameter)) {
            return false
        }
        const { spanStart, spanLength, coefficients } = this.#polynomial
        const local = (parameter - spanStart) / spanLength
        let offset = this.#degree * 3
        let u = coefficients[offset]
        let v = coefficients[offset + 1]
        let du = 0
        let dv = 0
        for (offset -= 3; offset >= 0; offset -= 3) {
            du = du * local + u
            dv = dv * local + v
            u = u * local + coefficients[offset]
            v = v * local + coefficients[offset + 1]
        }
        // B-spline curve span cache multiplies by the reciprocal span length.
        const scale = 1 / spanLength
        du *= scale
        dv *= scale

        const frame = this.#frame
        const state = this.#state
        const pair = this.#sinCos
        Trigonometry.sinCosInto(u, pair, 0)
        const sineU = pair[0]
        const cosineU = pair[1]
        const cylinder = this.#cylinder
        const cosine = this.#shape[1]
        const sine = this.#shape[2]
        const radius = cylinder ? this.#shape[0] : this.#shape[0] + v * sine
        const a1 = radius * cosineU
        const a2 = radius * sineU
        const a3 = v * cosine
        const r1 = sine * cosineU
        const r2 = sine * sineU
        for (let axis = 0; axis < 3; axis += 1) {
            const x = frame[axis]
            const y = frame[3 + axis]
            const z = frame[6 + axis]
            state[axis] = a1 * x + a2 * y + a3 * z + frame[9 + axis]
            state[3 + axis] = du * (-a2 * x + a1 * y) + dv * (cylinder ? z : r1 * x + r2 * y + cosine * z)
        }
        return true
    }

    /**
     * Evaluates curve orthogonality residual, the normalized distance derivative, at the last {@link RuledPcurveAdaptor.moveTo}.
     * @param {number[]} target Projected 3D point in working units.
     * @returns {number} Distance derivative along the lifted curve.
     */
    distanceDerivative(target) {
        const state = this.#state
        const dx = state[3]
        const dy = state[4]
        const dz = state[5]
        return (
            ((state[0] - target[0]) * dx + (state[1] - target[1]) * dy + (state[2] - target[2]) * dz) /
            Math.sqrt(dx * dx + dy * dy + dz * dz)
        )
    }

    /**
     * Selects the polynomial of the retained or newly located span.
     * @param {number} parameter Pcurve parameter.
     * @returns {boolean} Whether `#polynomial` is an unweighted polynomial containing the parameter strictly inside the trim.
     */
    #select(parameter) {
        if (!(parameter > this.#first && parameter < this.#last)) {
            return false
        }
        const span = resolveAdaptorCacheSpan(this.#curve, parameter, this.#cache, this.#degree)
        if (span === null) {
            return false
        }
        if (span !== this.#span) {
            const entry = BsplineCurveSpanEntries.resolve(this.#curve, span, this.#degree, this.#count)
            this.#polynomial = entry !== null && entry.dimension === 3 ? entry : null
            this.#span = span
        }
        return this.#polynomial !== null
    }
}

/** Projects lifted ruled-surface pcurves and their endpoints. */
export class LiftedRuledPcurve {
    /**
     * Uses one curve-on-surface adaptor for the endpoint queries in pcurve projection setup.
     * Each target retains independent roots and refinement. Deflection intervals and lattice points
     * depend on the lifted curve alone and can be evaluated once.
     * @param {object} curve Working B-spline pcurve.
     * @param {object} surface Ruled support in working coordinates.
     * @param {number[][]} targets Independent 3D curve endpoints.
     * @param {number} precision topology repair working distance tolerance.
     * @param {object|null} [source=null] Private transferred source that owns the working pcurve.
     * @returns {(object|null)[]} Ordered projections.
     */
    static projectEndpoints(curve, surface, targets, precision, source = null) {
        if (curve?.type !== 'bspline_curve' || !['cone', 'cylinder'].includes(surface?.type)) {
            return targets.map(() => null)
        }
        const adaptor = StepMeshingScope.hasPrivateStepGeometryInput(source) ? RuledPcurveAdaptor.create(curve, surface) : null
        /**
         * Evaluates only the derivative order requested by the caller.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @param {number} [order=2] Highest derivative order, from zero to two.
         * @returns {{ point: number[], d1: number[]|null, d2: number[]|null }} Owned position and the requested derivatives.
         */
        const state = (parameter, order = 2) => {
            const point = order === 0 && adaptor !== null ? adaptor.point(parameter) : null
            return point !== null
                ? { point, d1: null, d2: null }
                : LiftedRuledPcurve.#evaluateRuledPcurveState(curve, surface, parameter, order, order, adaptor)
        }
        const resolution =
            surface.type === 'cylinder' ? Math.min(surface.radius > 1e-7 ? 2 * Math.asin(1e-7 / (2 * surface.radius)) : 0, 1e-7) : 1e-7 * 0.01
        const search = { surfaceResolution: resolution, continuityIntervals: null }
        return LiftedRuledPcurve.#projectLiftedTargets(curve, state, targets, () => search, precision, adaptor)
    }

    /**
     * Searches the lifted B-spline for distance extrema on each candidate interval.
     * @param {object} curve Stored pcurve descriptor.
     * @param {function} state Adaptor position and first two derivatives evaluator.
     * @param {number[]} target Point in the adaptor's working coordinates.
     * @param {function(): import('./types.mjs').LiftedSearchRange} resolveSearch Supplies the target-independent search data.
     *     It is called at most once, and not at all for a target at an end of the curve.
     * @param {number} [precision=1e-7] Distance tolerance for the independent curve projection refinement.
     * @returns {{parameter: number, point: number[], distance: number}|null} Closest projection.
     */
    static projectLiftedPcurve(curve, state, target, resolveSearch, precision = 1e-7) {
        return LiftedRuledPcurve.#projectLiftedTargets(curve, state, [target], resolveSearch, precision)[0]
    }

    /**
     * Computes second derivatives of the lifted curve in the same order as the cone derivatives.
     * @param {object} curve Slant-coordinate pcurve.
     * @param {object} surface Ruled analytic frame.
     * @param {number} parameter Pcurve parameter.
     * @param {number} [order=2] Requested derivative order.
     * @returns {{point:number[], d1:number[], d2:number[]}} Lifted derivative state.
     */
    static evaluateSurfaceCurve(curve, surface, parameter, order = 2) {
        return LiftedRuledPcurve.#evaluateRuledPcurveState(curve, surface, parameter, order, 2)
    }

    /**
     * Searches the same finite adaptor for each target, independently retaining its minimum.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {(...args: unknown[]) => unknown} state Working state shared by this operation.
     * @param {number[][]} targets Targets used by the operation.
     * @param {function(): import('./types.mjs').LiftedSearchRange} resolveSearch Supplies the parametric resolution and C2 intervals,
     *     called once when at least one target needs the search.
     * @param {number} precision precision threshold in the current coordinate space.
     * @param {RuledPcurveAdaptor|null} [adaptor=null] Packed evaluator behind `state`, or null when only `state` evaluates the curve.
     * @returns {(object|null)[]} Closest projection of every target, in target order.
     */
    static #projectLiftedTargets(curve, state, targets, resolveSearch, precision, adaptor = null) {
        const bounds = curve.domain.map((parameter) => ({ parameter, point: state(parameter, 0).point }))
        const results = new Array(targets.length)
        const searches = []
        for (const [index, target] of targets.entries()) {
            const endpoints = bounds.map(({ parameter, point }) => ({
                parameter,
                point: point.slice(),
                distance: LiftedRuledPcurve.#squareDistance(point, target)
            }))
            const endpoint = endpoints.find((end) => Math.sqrt(end.distance) <= 1e-7)
            if (endpoint) {
                results[index] = endpoint
            } else {
                const scalar = LiftedRuledPcurve.#createDistanceFunction(state, target, adaptor)
                searches.push({ index, endpoints, target, scalar, roots: [] })
            }
        }
        if (!searches.length) {
            return results
        }

        const { surfaceResolution, continuityIntervals } = resolveSearch()
        const c2Intervals = continuityIntervals ?? LiftedRuledPcurve.#ruledPcurveContinuityIntervals(curve)
        const intervals = c2Intervals.length > 2 ? c2Intervals : LiftedRuledPcurve.#projectionIntervals(curve, state)
        let maximumInterval = 0
        for (let i = 1; i < intervals.length; i++) {
            maximumInterval = Math.max(maximumInterval, intervals[i] - intervals[i - 1])
        }
        // 2D B-spline parameter resolution keeps the inverse derivative bound at unit tolerance.
        const resolution = BsplineCurveProjection.resolveCurveParameterResolution(curve, surfaceResolution)
        if (resolution > 0 && Number.isFinite(resolution)) {
            for (let i = 1; i < intervals.length; i++) {
                const lower = intervals[i - 1]
                const upper = intervals[i]
                if (upper - lower <= resolution) {
                    continue
                }
                // Global curve distance search converts the scaled number of samples to int by truncation.
                const samples = Math.max(Math.trunc((17 * (upper - lower)) / maximumInterval), 3)
                const lattice = LiftedRuledPcurve.#sampleLiftedDistanceFunctions(state, searches, lower, upper, samples, adaptor)
                for (let index = 0; index < searches.length; index += 1) {
                    if (!CurveExtremaRoots.mayContainRoot(lattice[index])) {
                        continue
                    }
                    const { scalar, roots } = searches[index]
                    const { value, values } = scalar
                    const found = CurveExtremaRoots.findRoots(values, lower, upper, samples, resolution, value, lattice[index])
                    for (const root of found) {
                        CurveExtremaRoots.appendDistinctRoot(roots, root, resolution)
                    }
                }
            }
        }
        for (const search of searches) {
            results[search.index] = LiftedRuledPcurve.#closestLiftedProjection(curve, state, c2Intervals, search, precision)
        }
        return results
    }

    /**
     * Computes the orthogonality residual for each point using the same target-independent tangent.
     * @param {(parameter: number, order?: number) => {point: number[], d1: number[]}} state Ordinary lifted evaluator.
     * @param {{target: number[]}[]} searches Targets in search order.
     * @param {number} lower First parameter of the searched interval.
     * @param {number} upper Last parameter of the searched interval.
     * @param {number} samples Sample count requested by global curve distance search.
     * @param {RuledPcurveAdaptor|null} adaptor Packed evaluator behind `state`, or null.
     * @returns {number[][]} One root lattice per search.
     */
    static #sampleLiftedDistanceFunctions(state, searches, lower, upper, samples, adaptor) {
        const values = searches.map(() => [])
        CurveExtremaRoots.visitRootSamples(lower, upper, Math.max(samples * 2, 20), (parameter) => {
            if (adaptor !== null && adaptor.moveTo(parameter)) {
                for (let i = 0; i < searches.length; i += 1) {
                    values[i].push(adaptor.distanceDerivative(searches[i].target))
                }
                return
            }
            const first = state(parameter, 1)
            const speed = Math.sqrt(Vector3.dot(first.d1, first.d1))
            for (let i = 0; i < searches.length; i += 1) {
                values[i].push(LiftedRuledPcurve.#dotPointOffset(first.point, searches[i].target, first.d1) / speed)
            }
        })
        return values
    }

    /**
     * Compares distance extrema and finite endpoints for a single point.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {(...args: unknown[]) => unknown} state Working state shared by this operation.
     * @param {unknown} c2Intervals C2 intervals used by the operation.
     * @param {{target: number[], scalar: {values: (parameter: number) => {derivative: number}}, roots: number[], endpoints: {parameter: number, point: number[], distance: number}[]}} search Target point, stationary roots, and finite endpoints for this projection.
     * @param {number} precision Length tolerance used to refine the closest point.
     * @returns {object} Value.
     */
    static #closestLiftedProjection(curve, state, c2Intervals, { target, scalar, roots, endpoints }, precision) {
        let best = null
        for (const parameter of roots) {
            if (!(scalar.values(parameter).derivative > 0)) {
                continue
            }
            const point = state(parameter).point
            const distance = LiftedRuledPcurve.#squareDistance(point, target)
            if (!best || distance < best.distance) {
                best = { parameter, point, distance }
            }
        }
        const projection = AdaptorCurveProjection.refineGeometricProjection(target, best, curve.domain, precision, {
            /**
             * Polyline projection evaluates the lifted point independently of the first and second derivatives.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {unknown} Value produced by the current operation.
             */
            point: (parameter) => state(parameter, 0).point,
            /**
             * Local point-to-curve extremum search uses C2 boundaries, including when the global search used deflection intervals.
             * @param {unknown} seed Seed used by the operation.
             * @param {object} bounds Bounds used by the operation.
             * @returns {unknown} Value produced by the current operation.
             */
            locate(seed, bounds) {
                return AdaptorCurveProjection.locateCurveExtremum(AdaptorCurveProjection.c2ProjectionAttempts(c2Intervals, seed, bounds), precision, scalar)
            }
        })
        const distance = projection?.gap ?? Math.sqrt(projection?.distance ?? Infinity)
        if (projection && endpoints.every((endpoint) => distance < Math.sqrt(endpoint.distance) + 1e-7)) {
            return { parameter: projection.parameter, point: projection.point, distance: projection.distance }
        }
        return endpoints[0].distance < endpoints[1].distance ? endpoints[0] : endpoints[1]
    }

    /**
     * Evaluates the requested surface point and partial derivatives in component order.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`.
     * @param {object} surface Support surface descriptor for this operation with `semiAngle`, `radius`, `xAxis`.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number} order Order used by the operation.
     * @param {number} outputOrder Output order used by the operation.
     * @param {RuledPcurveAdaptor|null} [adaptor=null] Private adaptor whose retained span serves interior queries, or null.
     * @returns {{ point: number[], d1: number[]|null, d2: number[]|null }} Ruled pcurve state, or null when unavailable.
     */
    static #evaluateRuledPcurveState(curve, surface, parameter, order, outputOrder, adaptor = null) {
        // Point evaluation divides by the rational weight directly. First and second derivatives
        // use the reciprocal weight and select one-sided local derivatives at trim boundaries.
        const [uv, first = [0, 0], second = [0, 0]] =
            adaptor?.read(parameter, order) ??
            (order === 0
                ? [BsplineCurve.evaluateAdaptorPoint(curve, parameter, curve.domain)]
                : BsplineCurve.evaluateDerivatives(curve, parameter, order, { clampParameter: false, adaptorBounds: curve.domain }))
        const cylinder = surface.type === 'cylinder'
        const cosine = cylinder ? 1 : Trigonometry.cos(surface.semiAngle)
        const sine = cylinder ? 0 : Trigonometry.sin(surface.semiAngle)
        const [sineU, cosineU] = Trigonometry.sinCos(uv[0])
        const radius = cylinder ? surface.radius : surface.radius + uv[1] * sine
        const a1 = radius * cosineU
        const a2 = radius * sineU
        const a3 = uv[1] * cosine
        const r1 = sine * cosineU
        const r2 = sine * sineU
        const point = [0, 0, 0]
        const d1 = outputOrder >= 1 ? [0, 0, 0] : null
        const d2 = outputOrder >= 2 ? [0, 0, 0] : null
        for (let axis = 0; axis < 3; axis += 1) {
            const x = surface.xAxis[axis],
                y = surface.yAxis[axis],
                z = surface.zAxis[axis]
            const radial = a1 * x + a2 * y
            point[axis] = radial + a3 * z + surface.origin[axis]
            if (!d1) {
                continue
            }
            const du = -a2 * x + a1 * y
            const dv = cylinder ? z : r1 * x + r2 * y + cosine * z
            d1[axis] = first[0] * du + first[1] * dv
            if (!d2) {
                continue
            }
            const duv = cylinder ? 0 : -r2 * x + r1 * y
            const mixed = second[0] * du + second[1] * dv + 2 * first[0] * first[1] * duv
            d2[axis] = first[0] * first[0] * -radial + first[1] * first[1] * 0 + mixed
        }
        return { point, d1, d2 }
    }

    /**
     * Split the surface adaptor wherever the pcurve falls below C2.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `knotVector`, `degree`.
     * @returns {unknown} Value produced by the current operation.
     */
    static #ruledPcurveContinuityIntervals(curve) {
        const [first, last] = curve.domain
        const counts = new Map()
        for (const knot of curve.knotVector) {
            counts.set(knot, (counts.get(knot) ?? 0) + 1)
        }
        const breaks = [...counts].filter(([knot, count]) => knot > first && knot < last && count > curve.degree - 2).map(([knot]) => knot)
        return [first, ...breaks, last]
    }

    /**
     * Applies deflection-based curve intervals when the lifted adaptor has one C2 interval.
     * @param {object} curve Pcurve descriptor.
     * @param {function} state Lifted derivative evaluator.
     * @returns {number[]} Search interval boundaries.
     */
    static #projectionIntervals(curve, state) {
        const [first, last] = curve.domain
        let length = 0
        const initial = state(first, 0).point
        for (let index = 2; index <= 23; index += 1) {
            const parameter = (first * (23 - index) + (index - 1) * last) / 22
            length += Math.sqrt(LiftedRuledPcurve.#squareDistance(initial, state(parameter, 0).point))
        }
        if (length <= 1e-7 || length / (last - first) < 1e-3 || last - first > 10000) {
            return [first, last]
        }
        const deflection = Math.max((0.01 * length) / (2 * Math.PI), 1e-3)
        if (deflection > 1e3) {
            return [first, last]
        }
        const minimumLength = Math.max(0.00001 * length, 1e-7)
        const tolerance = Math.max(0.00001 * (last - first), 1e-9)
        const evaluation = {
            /**
             * Evaluates the lifted curve independently of its derivative order.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {unknown} XYZ position at the requested parameter.
             */
            evaluatePoint(parameter) {
                return state(parameter, 0).point
            },
            /**
             * Retains the curve-on-surface second derivative state used by curve sampling.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {{ point: unknown, tangent: unknown, secondDerivative: unknown }} Derivative state.
             */
            evaluateDerivativeState(parameter) {
                const value = state(parameter)
                return { point: value.point, tangent: value.d1, secondDerivative: value.d2 }
            },
            /**
             * C2 interval selection already established that this range is continuous.
             * @returns {unknown} Value produced by the current continuity intervals.
             */
            resolveContinuityIntervals() {
                return [first, last]
            }
        }
        // The shared edge walker halves the segment before applying the curve sampler's own midpoint test.
        return TangentialDeflection.resolveBsplineParameters(
            curve,
            first,
            last,
            {
                linearDeflection: deflection * 2,
                angularDeflection: Math.PI / 3,
                minimumCurveLength: minimumLength
            },
            { evaluation, parameterTolerance: tolerance }
        )
    }

    /**
     * Builds the normalized derivative of the point-to-curve distance function.
     * @param {function} state Lifted first and second derivatives evaluator.
     * @param {number[]} target 3D projection point.
     * @param {RuledPcurveAdaptor|null} adaptor Packed evaluator behind `state`, or null.
     * @returns {{value: Function, values: Function}} Separate Value and Values calls.
     */
    static #createDistanceFunction(state, target, adaptor) {
        /**
         * The orthogonality residual requires only the first derivative of the lifted curve.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {number} Value.
         */
        function value(parameter) {
            if (adaptor !== null && adaptor.moveTo(parameter)) {
                return adaptor.distanceDerivative(target)
            }
            const first = state(parameter, 1)
            const speed = Math.sqrt(Vector3.dot(first.d1, first.d1))
            return LiftedRuledPcurve.#dotPointOffset(first.point, target, first.d1) / speed
        }
        /**
         * Compute the scalar residual first, then use the second derivative to differentiate it.
         * @param {number} parameter Parameter on the input curve, in its own parameterization.
         * @returns {{ value: number, derivative: number }} Value.
         */
        function values(parameter) {
            const scalar = value(parameter)
            const second = state(parameter)
            const secondSpeed = Math.sqrt(Vector3.dot(second.d1, second.d1))
            return {
                value: scalar,
                derivative:
                    secondSpeed +
                    LiftedRuledPcurve.#dotPointOffset(second.point, target, second.d2) / secondSpeed -
                    (scalar * Vector3.dot(second.d1, second.d2)) / (secondSpeed * secondSpeed)
            }
        }
        return {
            value,
            values,
            /**
             * Neighboring C2 intervals compare unnormalized endpoint derivatives.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number} Value.
             */
            slope(parameter) {
                const first = state(parameter, 1)
                return LiftedRuledPcurve.#dotPointOffset(first.point, target, first.d1)
            },
            /**
             * Record the second derivative at a root and the first derivative at a discontinuity.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @param {unknown} boundary Boundary used by the operation.
             * @returns {{ parameter: unknown, point: unknown, distance: number, residual: number }} Value.
             */
            result(parameter, boundary) {
                const point = state(parameter, boundary ? 1 : 2).point
                return { parameter, point, distance: LiftedRuledPcurve.#squareDistance(point, target), residual: value(parameter) }
            }
        }
    }

    /**
     * Computes (point − target) · direction without allocating a temporary vector.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {number[]} target Target used by the operation.
     * @param {number[]} direction Direction used by the operation.
     * @returns {number} Value.
     */
    static #dotPointOffset(point, target, direction) {
        return (point[0] - target[0]) * direction[0] + (point[1] - target[1]) * direction[1] + (point[2] - target[2]) * direction[2]
    }

    /**
     * Computes the 3D point squared distance in component order.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {number[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #squareDistance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return x * x + y * y + z * z
    }
}

// Sample count for finding roots at surface continuity breaks.
const CONTINUITY_ROOT_SAMPLES = 20

/** Evaluates and projects a B-spline pcurve lifted onto a surface. */
export class LiftedBsplinePcurve {
    /**
     * Projects a physical endpoint using the distance extrema of the lifted curve.
     * @param {object} curve Stored pcurve in the solver coordinates with three-component poles.
     * @param {object} surface B-spline support in working units.
     * @param {number[]} target Evaluated 3D edge endpoint in the same units.
     * @param {number} [precision=1e-7] topology repair projection precision in working units.
     * @returns {{parameter: number, point: number[], distance: number}|null} Closest minimum.
     */
    static projectPcurve(curve, surface, target, precision = 1e-7) {
        return LiftedBsplinePcurve.createPcurveProjector(curve, surface, precision)?.(target) ?? null
    }

    /**
     * Creates a shared projector for both endpoints of one edge.
     * Its single curve-on-surface evaluator fixes the C2 intervals and the surface resolution, and neither depends on a
     * target. They are resolved once, and only for a target that does not coincide with an end of the lifted curve.
     * @param {object} curve Stored pcurve in the solver coordinates with three-component poles, unchanged while the projector is used.
     * @param {object} surface B-spline support in working units, unchanged while the projector is used.
     * @param {number} [precision=1e-7] topology repair projection precision in working units.
     * @returns {(function(number[]): {parameter: number, point: number[], distance: number}|null)|null} Closest minimum for an
     *     evaluated 3D endpoint in working units, or null for other geometry.
     */
    static createPcurveProjector(curve, surface, precision = 1e-7) {
        if (curve?.type !== 'bspline_curve' || surface?.type !== 'bspline_surface') {
            return null
        }
        let search = null
        /**
         * Initializes the target-independent part of the curve distance search on first use.
         * @returns {import('./types.mjs').LiftedSearchRange} Intervals and parametric resolution of the lifted curve.
         */
        const resolveSearch = () =>
            (search ??= {
                surfaceResolution: Math.min(...BsplineSurfaceResolution.resolveSurfaceResolutions(surface, 1e-7)),
                continuityIntervals: LiftedBsplinePcurve.#resolveOrderedIntervals(curve, surface)
            })
        /**
         * Evaluates the lifted curve at the order requested by the search.
         * @param {number} parameter Curve parameter.
         * @param {number} [order=2] Requested derivative order.
         * @returns {{point: number[], d1: number[]|null, d2: number[]|null}} Adaptor state.
         */
        const state = (parameter, order) => LiftedBsplinePcurve.#evaluateSurfaceCurve(curve, surface, parameter, order)
        // Surface evaluator retains its polynomial cache throughout the root search.
        return (target) =>
            withBsplineSurfaceEvaluationContext(surface, () =>
                LiftedRuledPcurve.projectLiftedPcurve(curve, state, target, resolveSearch, precision)
            )
    }

    /**
     * Counts C2 intervals, including crossings of surface knots.
     * @param {object} curve Stored pcurve with the solver parameters.
     * @param {object} surface Hosting B-spline surface.
     * @returns {number[]} Increasing C2 interval boundaries.
     */
    static #resolveOrderedIntervals(curve, surface) {
        const [first, last] = curve.domain
        const parameters = [first, ...LiftedBsplinePcurve.#continuityKnots(curve.knotVector, curve.degree), last]
        // Evaluate the same 41 parameters for every surface knot along either axis.
        let samples = null
        for (const [axis, knots, degree] of [
            [0, surface.uKnotVector, surface.uDegree],
            [1, surface.vKnotVector, surface.vDegree]
        ]) {
            for (const knot of LiftedBsplinePcurve.#continuityKnots(knots, degree)) {
                if (samples === null) {
                    samples = []
                    CurveExtremaRoots.visitRootSamples(first, last, 2 * CONTINUITY_ROOT_SAMPLES, (parameter) =>
                        samples.push(BsplineCurve.evaluateDerivatives(curve, parameter, 1)[0])
                    )
                }
                const values = samples.map((point) => point[axis] - knot)
                if (!CurveExtremaRoots.mayContainRoot(values)) {
                    continue
                }
                /**
                 * Measures the signed coordinate difference from this surface knot.
                 * @param {number} parameter Curve parameter.
                 * @returns {{value: number, derivative: number}} Offset of the crossed coordinate and its derivative.
                 */
                const offset = (parameter) => {
                    const [point, derivative] = BsplineCurve.evaluateDerivatives(curve, parameter, 1)
                    return { value: point[axis] - knot, derivative: derivative[axis] }
                }
                const roots = CurveExtremaRoots.findRoots(offset, first, last, CONTINUITY_ROOT_SAMPLES, 1e-10, undefined, values)
                for (const root of roots) {
                    if (root - first >= 1e-10 && last - root >= 1e-10 && parameters.every((value) => Math.abs(value - root) > 1e-10)) {
                        parameters.push(root)
                    }
                }
            }
        }
        return parameters.sort((left, right) => left - right)
    }

    /**
     * Creates a reusable line-on-B-spline-surface endpoint projector.
     * Edge projection keeps one curve-on-surface evaluator while projecting
     * both edge endpoints and, when necessary, its midpoint. Its C2 intervals
     * combine pcurve intervals with roots at every support continuity break.
     * @param {object} curve Stored 2D line and its finite search domain.
     * @param {object} surface Transferred B-spline support.
     * @param {number} [precision=1e-7] topology repair projection precision in working units.
     * @returns {(function(number[]): object|null)|null} Projector or unsupported geometry.
     */
    static createLiftedLinePcurveProjector(curve, surface, precision = 1e-7) {
        if (curve?.type !== 'line' || surface?.type !== 'bspline_surface') {
            return null
        }
        const [first, last] = curve.domain
        // Treat the lifted curve as a general parametric curve. Its generic
        // deflection walker needs endpoint metadata; evaluation remains the true line-on-surface adaptor.
        const proxy = {
            ...curve,
            type: 'other',
            controlPoints: [first, last].map((p) => [curve.origin[0] + curve.direction[0] * p, curve.origin[1] + curve.direction[1] * p, 0]),
            knotVector: [first, first, last, last],
            degree: 1
        }
        const parameters = [first, last]
        for (const [axis, knots, degree] of [
            [0, surface.uKnotVector, surface.uDegree],
            [1, surface.vKnotVector, surface.vDegree]
        ]) {
            for (const knot of LiftedBsplinePcurve.#continuityKnots(knots, degree)) {
                const roots = CurveExtremaRoots.findRoots(
                    (parameter) => ({
                        value: curve.origin[axis] + curve.direction[axis] * parameter - knot,
                        derivative: curve.direction[axis]
                    }),
                    first,
                    last,
                    20,
                    1e-10
                )
                for (const root of roots) {
                    if (root - first >= 1e-10 && last - root >= 1e-10 && parameters.every((value) => Math.abs(value - root) > 1e-10)) {
                        parameters.push(root)
                    }
                }
            }
        }
        parameters.sort((a, b) => a - b)
        const resolution = Math.min(...BsplineSurfaceResolution.resolveSurfaceResolutions(surface, 1e-7))
        const adaptor = createBsplineOnSurfaceAdaptor(surface, curve)
        if (!adaptor) {
            return null
        }
        const search = { surfaceResolution: resolution, continuityIntervals: parameters }
        return (target) =>
            withBsplineSurfaceEvaluationContext(surface, () =>
                LiftedRuledPcurve.projectLiftedPcurve(
                    proxy,
                    (parameter, order = 2) => {
                        if (order === 0) {
                            return { point: adaptor.point(parameter) }
                        }
                        return adaptor.state(parameter, order)
                    },
                    target,
                    () => search,
                    precision
                )
            )
    }

    /**
     * Evaluates the lifted curve using cached pcurve and B-spline surface adaptors.
     * @param {object} curve Stored pcurve with three-component poles.
     * @param {object} surface B-spline support descriptor.
     * @param {number} parameter Curve parameter.
     * @param {number} [order=2] Requested derivative order.
     * @returns {{point: number[], d1: number[]|null, d2: number[]|null}} Adaptor state with the requested derivatives.
     */
    static #evaluateSurfaceCurve(curve, surface, parameter, order = 2) {
        if (order === 0) {
            const point = CachedSurfaceEvaluation.evaluateCachedPoint(surface, BsplineCurve.evaluateDerivatives(curve, parameter, 0)[0])
            return { point, d1: null, d2: null }
        }
        const [uv, first = [0, 0], second = [0, 0]] = BsplineCurve.evaluateDerivatives(curve, parameter, order)
        const state = CachedSurfaceEvaluation.evaluateCachedDerivativeState(surface, uv, order)
        const d1 = state.tangentU.map((value, axis) => first[0] * value + first[1] * state.tangentV[axis])
        if (order === 1) {
            return { point: state.point, d1, d2: null }
        }
        // Form the mixed term first, then add the pure second derivatives.
        const mixed = state.tangentU.map(
            (value, axis) => second[0] * value + second[1] * state.tangentV[axis] + 2 * first[0] * first[1] * state.crossDerivative[axis]
        )
        const d2 = state.secondU.map((value, axis) => first[0] * first[0] * value + first[1] * first[1] * state.secondV[axis] + mixed[axis])
        return { point: state.point, d1, d2 }
    }

    /**
     * Returns inner B-spline knots at which continuity is lower than C2.
     * @param {unknown} knots Knots used by the operation.
     * @param {number} degree Degree used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #continuityKnots(knots, degree) {
        const counts = new Map()
        for (const knot of knots) {
            counts.set(knot, (counts.get(knot) ?? 0) + 1)
        }
        return [...counts]
            .slice(1, -1)
            .filter(([, count]) => count > degree - 2)
            .map(([knot]) => knot)
    }
}
