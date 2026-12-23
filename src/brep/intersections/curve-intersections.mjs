import { PolygonInterference } from '../topology/faces/polygon-interference.mjs'
import { ExtremaFunctionSetRoot } from '../surfaces/bspline/extrema/extrema-function-set-root.mjs'
import { intersectPlanarLineBspline } from '../planar/healing/edge-intersections.mjs'
import {
    findIntersectionFallback,
    prepareCurveIntersectionPolygons,
    projectPlanarCurveParameter,
    bsplineC1Intervals
} from './curve-polygons.mjs'

/** Resolves and compares transitions at planar intersections. */
class CurveIntersectionTransitions {
    // Implicit and parametric curve intersection uses these two geometric tests independently of coincidence tolerance.
    static #ANGULAR_TOLERANCE = 1e-8
    static #NULL_DERIVATIVE = 1e-12

    /**
     * Applies intersection transition classification for the duplicate check.
     * @param {object} context Curve adaptors for this intersection.
     * @param {number[]} point First and second parameters with their position enums.
     * @returns {object[]} Transition descriptors for the first and second curves.
     */
    static resolve(context, point) {
        const first = context.firstCurve.derivatives(point[0])
        const second = context.secondCurve.derivatives(point[1])
        let firstTangent = first.d1
        let secondTangent = second.d1
        let firstMagnitude = CurveIntersectionTransitions.#magnitude(firstTangent)
        let secondMagnitude = CurveIntersectionTransitions.#magnitude(secondTangent)
        let cross = CurveIntersectionTransitions.#crossed(firstTangent, secondTangent)
        if (
            firstMagnitude > CurveIntersectionTransitions.#NULL_DERIVATIVE &&
            secondMagnitude > CurveIntersectionTransitions.#NULL_DERIVATIVE &&
            Math.abs(cross) > CurveIntersectionTransitions.#ANGULAR_TOLERANCE * (firstMagnitude * secondMagnitude)
        ) {
            return cross < 0 ? [{ type: 0 }, { type: 1 }] : [{ type: 1 }, { type: 0 }]
        }

        let firstCurvature = true
        let secondCurvature = true
        if (CurveIntersectionTransitions.#squaredMagnitude(firstTangent) <= CurveIntersectionTransitions.#NULL_DERIVATIVE) {
            firstTangent = first.d2
            firstCurvature = false
            if (CurveIntersectionTransitions.#squaredMagnitude(firstTangent) <= CurveIntersectionTransitions.#NULL_DERIVATIVE) {
                return [{ type: 3 }, { type: 3 }]
            }
        }
        if (CurveIntersectionTransitions.#squaredMagnitude(secondTangent) <= CurveIntersectionTransitions.#NULL_DERIVATIVE) {
            secondTangent = second.d2
            secondCurvature = false
            if (CurveIntersectionTransitions.#squaredMagnitude(secondTangent) <= CurveIntersectionTransitions.#NULL_DERIVATIVE) {
                return [{ type: 3 }, { type: 3 }]
            }
        }
        cross = CurveIntersectionTransitions.#crossed(firstTangent, secondTangent)
        firstMagnitude = CurveIntersectionTransitions.#magnitude(firstTangent)
        secondMagnitude = CurveIntersectionTransitions.#magnitude(secondTangent)
        if (Math.abs(cross) > CurveIntersectionTransitions.#ANGULAR_TOLERANCE * (firstMagnitude * secondMagnitude)) {
            return cross < 0 ? [{ type: 0 }, { type: 1 }] : [{ type: 1 }, { type: 0 }]
        }

        const opposite = firstTangent[0] * secondTangent[0] + firstTangent[1] * secondTangent[1] < 0
        let firstSituation = 2
        let secondSituation = 2
        if (firstCurvature || secondCurvature) {
            const normal = [-firstTangent[1], firstTangent[0]]
            const firstValue = firstCurvature ? normal[0] * first.d2[0] + normal[1] * first.d2[1] : 0
            const secondValue = secondCurvature ? normal[0] * second.d2[0] + normal[1] * second.d2[1] : 0
            if (Math.abs(firstValue - secondValue) > CurveIntersectionTransitions.#ANGULAR_TOLERANCE) {
                if (secondValue > firstValue) {
                    secondSituation = 0
                    firstSituation = opposite ? 0 : 1
                } else {
                    secondSituation = 1
                    firstSituation = opposite ? 1 : 0
                }
            }
        }
        return [
            { type: 2, tangent: true, situation: firstSituation, opposite },
            { type: 2, tangent: true, situation: secondSituation, opposite }
        ]
    }

    /**
     * Tests two transition records for equality before storing an intersection.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {boolean} Value produced by the current operation.
     */
    static equal(first, second) {
        return first.every((transition, index) => {
            const other = second[index]
            return (
                transition.type === other.type &&
                (transition.type !== 2 ||
                    (transition.tangent === other.tangent &&
                        transition.situation === other.situation &&
                        transition.opposite === other.opposite))
            )
        })
    }

    /**
     * Computes 2D cross product without changing evaluation order.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #crossed(first, second) {
        return first[0] * second[1] - first[1] * second[0]
    }

    /**
     * Computes squared 2D vector length.
     * @param {number[]} vector Direction or displacement components used by the computation.
     * @returns {number} Value.
     */
    static #squaredMagnitude(vector) {
        return vector[0] * vector[0] + vector[1] * vector[1]
    }

    /**
     * Computes 2D vector length.
     * @param {unknown} vector Direction or displacement components used by the computation.
     * @returns {number} Value.
     */
    static #magnitude(vector) {
        return Math.sqrt(CurveIntersectionTransitions.#squaredMagnitude(vector))
    }
}

/**
 * Identity-keyed side table that creates its WeakMap on the first write.
 *
 * A planar curve intersection owns several such tables for transitions and segment
 * endpoint positions, and most intersections never record an entry. Reads on an
 * untouched table answer undefined without allocating an ephemeron table.
 *
 * @template {object} Key
 * @template Value
 */
export class LazyWeakTable {
    /** @type {WeakMap<Key, Value>|null} */
    #entries = null

    /**
     * Reads the value recorded for one key, exactly as WeakMap.prototype.get does.
     * @param {Key} key Identity passed to set(); any other value, including a primitive, has no entry.
     * @returns {Value|undefined} Recorded value, or undefined when the key was never set.
     */
    get(key) {
        return this.#entries === null ? undefined : this.#entries.get(key)
    }

    /**
     * Records a value for one key and creates the backing WeakMap on first use.
     * @param {Key} key Identity that owns the value; held weakly.
     * @param {Value} value Value returned by later get() calls with the same key.
     * @returns {void}
     * @throws {TypeError} When `key` cannot be held weakly, as WeakMap.prototype.set does.
     */
    set(key, value) {
        if (this.#entries === null) {
            this.#entries = new WeakMap()
        }
        this.#entries.set(key, value)
    }
}

/** Finds and refines intersections between bounded planar curves. */
export class PlanarCurveIntersections {
    static #PARAMETER_TOLERANCE = 1e-10

    /**
     * Computes planar parametric-curve intersections with polygon interference,
     * recursive tangent-zone refinement and exact two-parameter point refinement.
     *
     * @param {object} firstCurve Curve adaptor exposing value and derivatives.
     * @param {number[]} firstRange First trimmed domain.
     * @param {object} secondCurve Second curve adaptor.
     * @param {number[]} secondRange Second trimmed domain.
     * @param {{tolerance?: number, trace?: (record: object) => void, onSegmentEndpoints?: Function,
     * polygonLattices?: import('./curve-polygons.mjs').CurvePolygonLatticeCache|null}} [options] Diagnostic options and
     * the owning wire operation's polygon lattices, which require both adaptors' point evaluation to stay unchanged while that operation runs.
     * @returns {{points: number[][], segments: number[][]}} Parameters and endpoint-position enums.
     */
    static intersect(firstCurve, firstRange, secondCurve, secondRange, options = {}) {
        const tolerance = Math.max(options.tolerance ?? 1e-10, 1e-10)
        const curveFirst = firstCurve.type === 'bspline_curve' && secondCurve.type === 'line'
        const lineFirst = firstCurve.type === 'line' && secondCurve.type === 'bspline_curve'
        if (curveFirst || lineFirst) {
            // A line and spline can use the implicit line equation directly.
            const line = curveFirst ? secondCurve : firstCurve
            const spline = curveFirst ? firstCurve : secondCurve
            const lineRange = curveFirst ? secondRange : firstRange
            const splineRange = curveFirst ? firstRange : secondRange
            const direction = line.derivatives(0).d1
            const geometry = { origin: line.value(0), direction }
            if (direction.every(Number.isFinite) && (direction[0] !== 0 || direction[1] !== 0)) {
                let segmentEndpoints = []
                const points = intersectPlanarLineBspline(geometry, lineRange, spline, splineRange, {
                    curveFirst,
                    lineTolerance: tolerance,
                    curveTolerance: tolerance,
                    coincidenceTolerance: tolerance,
                    adaptorBounds: spline.domain,
                    allowNonMonotone: true,
                    /**
                     * Computes on segments for curve intersections.
                     * @param {unknown} value Input value to evaluate or validate.
                     * @returns {void}
                     */
                    onSegments(value) {
                        segmentEndpoints = value
                    }
                })
                if (points !== null) {
                    const segments = segmentEndpoints.map(([first, last]) => {
                        const a = curveFirst ? [first[1], first[0], first[3], first[2]] : first
                        const b = curveFirst ? [last[1], last[0], last[3], last[2]] : last
                        options.onSegmentEndpoints?.(a, b)
                        return [a[0], b[0], a[1], b[1]]
                    })
                    return { points: curveFirst ? points.map(([a, b, pa, pb]) => [b, a, pb, pa]) : points, segments }
                }
            }
        }
        const result = { points: [], segments: [] }
        const context = {
            firstCurve,
            secondCurve,
            firstRange,
            secondRange,
            tolerance,
            result,
            trace: options.trace,
            polygonLattices: options.polygonLattices ?? null,
            // Entries are recorded only for appended endpoint intersection points, for points and overlap segments
            // merged from composite C1 intervals, and for tangent overlap segments; each table allocates on first write.
            transitions: new LazyWeakTable(),
            segmentPositions: new LazyWeakTable(),
            segmentOpposite: new LazyWeakTable()
        }
        if (curveFirst || lineFirst) {
            // Preserve the existing general fallback when the line solver
            // cannot yet represent this curve or a tangential intersection.
            context.lineConicFallback = true
            PlanarCurveIntersections.#refineIntersections(context, firstRange, secondRange, 0)
            return PlanarCurveIntersections.#finishIntersection(context, options.onSegmentEndpoints)
        }
        const firstIntervals = bsplineC1Intervals(firstCurve, firstRange)
        const secondIntervals = bsplineC1Intervals(secondCurve, secondRange)
        if (firstIntervals.length === 1 && secondIntervals.length === 1) {
            PlanarCurveIntersections.#refineIntersections(context, firstRange, secondRange, 0)
            PlanarCurveIntersections.#appendEndpointIntersections(context)
        } else {
            // 2D curve intersection clips each C1 interval to its requested domain,
            // then Append remaps local endpoint positions against the full adaptor.
            const fullFirst = firstIntervals.length > 1 ? firstCurve.domain : firstRange
            const fullSecond = secondIntervals.length > 1 ? secondCurve.domain : secondRange
            for (const secondInterval of secondIntervals) {
                for (const firstInterval of firstIntervals) {
                    const localFirst = [Math.max(firstRange[0], firstInterval[0]), Math.min(firstRange[1], firstInterval[1])]
                    const localSecond = [Math.max(secondRange[0], secondInterval[0]), Math.min(secondRange[1], secondInterval[1])]
                    if (
                        (firstIntervals.length > 1 && localFirst[1] - localFirst[0] <= 1e-10) ||
                        (secondIntervals.length > 1 && localSecond[1] - localSecond[0] <= 1e-10)
                    ) {
                        continue
                    }
                    const localResult = { points: [], segments: [] }
                    const local = {
                        ...context,
                        firstRange: localFirst,
                        secondRange: localSecond,
                        result: localResult,
                        transitions: new LazyWeakTable(),
                        segmentPositions: new LazyWeakTable(),
                        segmentOpposite: new LazyWeakTable(),
                        endpointStates: new WeakMap()
                    }
                    PlanarCurveIntersections.#refineIntersections(local, localFirst, localSecond, 0)
                    PlanarCurveIntersections.#appendEndpointIntersections(local)
                    for (const point of localResult.points) {
                        const transition = local.transitions.get(point) ?? CurveIntersectionTransitions.resolve(local, point)
                        PlanarCurveIntersections.#remapCompositePosition(point, fullFirst, fullSecond)
                        context.transitions.set(point, transition)
                        PlanarCurveIntersections.#insertPoint(result.points, point, context)
                    }
                    for (const segment of localResult.segments) {
                        PlanarCurveIntersections.#mergeCompositeSegment(context, local, segment, fullFirst, fullSecond)
                    }
                }
            }
        }
        return PlanarCurveIntersections.#finishIntersection(context, options.onSegmentEndpoints)
    }

    /**
     * Refines a polyline intersection section point, expanding the two search intervals
     * independently when the bounded root is unavailable or its UV residual exceeds tolerance.
     * @param {{value: (t: number) => number[], derivatives: (t: number) => {point: number[], d1: number[]}}} firstCurve First UV adaptor.
     * @param {{parameters: number[]}} firstPolygon Ordered first-curve lattice parameters.
     * @param {{segmentIndex: number, parameter: number}} firstOccurrence One-based first segment index and local interpolation fraction.
     * @param {{value: (t: number) => number[], derivatives: (t: number) => {point: number[], d1: number[]}}} secondCurve Second UV adaptor.
     * @param {{parameters: number[]}} secondPolygon Ordered second-curve lattice parameters.
     * @param {{segmentIndex: number, parameter: number}} secondOccurrence One-based second segment index and local interpolation fraction.
     * @param {number} tolerance Maximum UV distance between the evaluated points.
     * @param {{failed?: boolean, lastRoot?: number[]}} [status={}] Receives the last converged parameters and any failed-attempt flag.
     * @returns {number[]|null} Parameters on both curves at a verified intersection, or null if none is found.
     */
    static refineSectionPoint(
        firstCurve,
        firstPolygon,
        firstOccurrence,
        secondCurve,
        secondPolygon,
        secondOccurrence,
        tolerance,
        status = {}
    ) {
        const searches = [
            PlanarCurveIntersections.#sectionSearch(firstPolygon, firstOccurrence),
            PlanarCurveIntersections.#sectionSearch(secondPolygon, secondOccurrence)
        ]
        const polygons = [firstPolygon, secondPolygon]
        const bounds = searches.map((search) => [search.lower, search.upper])
        const seed = searches.map((search) => search.seed)
        /**
         * Evaluates the distance residual and its Jacobian at a candidate root.
         * @param {number[]} parameters Trial parameters on the first and second curves, in that order.
         * @returns {{residual: number[], jacobian: number[][]}} Signed UV difference and 2D curve tangent columns.
         */
        const values = (parameters) => {
            const firstState = firstCurve.derivatives(parameters[0])
            const secondState = secondCurve.derivatives(parameters[1])
            // Compute only the residual and Jacobian here. The search
            // direction requires a separate solve only when the iteration needs a step.
            return {
                residual: [firstState.point[0] - secondState.point[0], firstState.point[1] - secondState.point[1]],
                jacobian: [
                    [firstState.d1[0], -secondState.d1[0]],
                    [firstState.d1[1], -secondState.d1[1]]
                ]
            }
        }
        /**
         * Runs one bounded Newton attempt and preserves the sticky error state.
         * @returns {number[]|null} Converged parameters within UV tolerance, or null to retry.
         */
        const attempt = () => {
            const root = ExtremaFunctionSetRoot.solveExtremaFunctionSetRoot(seed, bounds, values, {
                maxIterations: 60,
                parameterTolerance: PlanarCurveIntersections.#PARAMETER_TOLERANCE,
                /**
                 * Computes the pcurve separation using positions alone.
                 * @param {number[]} parameters Trial parameters on the two curves.
                 * @returns {number[]} Signed UV residual at the trial point.
                 */
                value(parameters) {
                    const first = firstCurve.value(parameters[0])
                    const second = secondCurve.value(parameters[1])
                    return [first[0] - second[0], first[1] - second[1]]
                }
            })
            if (!root) {
                status.failed = true
                return null
            }
            status.lastRoot = root
            return PlanarCurveIntersections.#distanceSquared(firstCurve.value(root[0]), secondCurve.value(root[1])) <= tolerance * tolerance
                ? root
                : null
        }
        let root = attempt()
        for (let axis = 0; axis < 2 && !root; axis += 1) {
            const polygon = polygons[axis],
                index = searches[axis].index,
                count = polygon.parameters.length - 1
            const original = bounds[axis].slice()
            let diff = 1
            do {
                diff += 1
                if (index - diff <= 1) {
                    bounds[axis][0] = polygon.parameters[0]
                    diff = 0
                } else {
                    bounds[axis][0] = polygon.parameters[index - diff - 1]
                }
                root = attempt()
                if (diff > 3) {
                    diff += Math.trunc(index / 2)
                }
            } while (!root && diff !== 0)
            if (!root) {
                bounds[axis][0] = original[0]
                diff = 1
                do {
                    diff += 1
                    if (index + diff >= count - 1) {
                        bounds[axis][1] = polygon.parameters.at(-1)
                        diff = 0
                    } else {
                        bounds[axis][1] = polygon.parameters[index + diff]
                    }
                    root = attempt()
                    if (diff > 3) {
                        diff += 1 + Math.trunc((count - index) / 2)
                    }
                } while (!root && diff !== 0)
            }
            bounds[axis][1] = original[1]
        }
        return root
    }

    /**
     * Publishes bounded overlap endpoints after merging adjacent C1 intervals.
     * Curve position belongs to each stored transition, including remapped composite endpoints.
     * @param {object} context Completed polygon/root intersection state.
     * @param {Function|undefined} receive Optional consumer of original ordered endpoint records.
     * @returns {object} Original public point and segment parameter records.
     */
    static #finishIntersection(context, receive) {
        if (receive) {
            for (const segment of context.result.segments) {
                const [first, last] = context.segmentPositions.get(segment)
                receive([segment[0], segment[2], ...first], [segment[1], segment[3], ...last])
            }
        }
        return context.result
    }

    /**
     * Refines polyline intersections and recursively narrows tangent zones.
     * @param {object|undefined} context Context retained across evaluations of this operation with `lineConicFallback`, `trace`, `segmentPositions`.
     * @param {number[]} firstRange First range used by the operation.
     * @param {number[]} secondRange Second range used by the operation.
     * @param {number} iteration Iteration used by the operation.
     * @returns {void}
     */
    static #refineIntersections(context, firstRange, secondRange, iteration) {
        if (iteration > 10) {
            return
        }
        const { firstCurve, secondCurve, tolerance, result } = context
        const polygons = prepareCurveIntersectionPolygons(
            firstCurve,
            firstRange,
            secondCurve,
            secondRange,
            iteration,
            tolerance,
            !context.lineConicFallback,
            context.polygonLattices
        )
        let interference = PolygonInterference.compute(polygons.first, polygons.second)
        const isFull =
            polygons.first.points.length - 1 === polygons.firstCount && polygons.second.points.length - 1 === polygons.secondCount
        /**
         * Processes crossing candidates, requesting the full polygon when refinement has no root.
         * @param {boolean} full Whether to full.
         * @returns {boolean} Whether the operation succeeds.
         */
        function findPoints(full) {
            let error = false
            for (const section of interference.sectionPoints) {
                const status = { failed: false }
                const root = PlanarCurveIntersections.refineSectionPoint(
                    firstCurve,
                    polygons.first,
                    section.first,
                    secondCurve,
                    polygons.second,
                    section.second,
                    tolerance,
                    status
                )
                error ||= status.failed
                if (!root && !full) {
                    return false
                }
                if (error) {
                    continue
                }
                let candidate = root ?? status.lastRoot
                if (!candidate) {
                    continue
                }
                let firstPoint = firstCurve.derivatives(candidate[0]).point
                let secondPoint = secondCurve.derivatives(candidate[1]).point
                let distance = Math.sqrt(PlanarCurveIntersections.#distanceSquared(firstPoint, secondPoint))
                if (!root && distance > tolerance) {
                    const firstIndex = PlanarCurveIntersections.#sectionSearch(polygons.first, section.first).index
                    const secondIndex = PlanarCurveIntersections.#sectionSearch(polygons.second, section.second).index
                    candidate = findIntersectionFallback(
                        firstCurve,
                        [polygons.first.parameters[firstIndex - 1], polygons.first.parameters[firstIndex]],
                        secondCurve,
                        [polygons.second.parameters[secondIndex - 1], polygons.second.parameters[secondIndex]],
                        tolerance,
                        candidate,
                        distance
                    )
                    firstPoint = firstCurve.derivatives(candidate[0]).point
                    secondPoint = secondCurve.derivatives(candidate[1]).point
                    distance = Math.sqrt(PlanarCurveIntersections.#distanceSquared(firstPoint, secondPoint))
                }
                if (!(distance <= tolerance)) {
                    continue
                }
                if (result.points.some((point) => Math.abs(point[0] - candidate[0]) <= 1e-9 && Math.abs(point[1] - candidate[1]) <= 1e-9)) {
                    continue
                }
                PlanarCurveIntersections.#insertPoint(
                    result.points,
                    PlanarCurveIntersections.#makeIntersectionPoint(context, candidate, firstPoint, secondPoint),
                    context
                )
            }
            return true
        }
        if (!findPoints(isFull) && !isFull) {
            if (polygons.first.points.length - 1 < polygons.firstCount) {
                polygons.first = polygons.fullFirst()
            }
            if (polygons.second.points.length - 1 < polygons.secondCount) {
                polygons.second = polygons.fullSecond()
            }
            interference = PolygonInterference.compute(polygons.first, polygons.second)
            findPoints(true)
        }
        context.trace?.({ iteration, firstRange, secondRange, polygons, interference })
        for (const zone of interference.tangentZones) {
            const firstParameters = zone.map((point) => PlanarCurveIntersections.#polygonParameter(polygons.first, point.first))
            const secondParameters = zone.map((point) => PlanarCurveIntersections.#polygonParameter(polygons.second, point.second))
            const firstLimits = [Math.min(...firstParameters), Math.max(...firstParameters)]
            const secondLimits = [Math.min(...secondParameters), Math.max(...secondParameters)]
            if ((polygons.first.deflection > tolerance || polygons.second.deflection > tolerance) && iteration < 10) {
                PlanarCurveIntersections.#refineIntersections(context, firstLimits, secondLimits, iteration + 1)
                continue
            }
            const firstPoint = firstCurve.value(firstLimits[0])
            const reversed =
                PlanarCurveIntersections.#distanceSquared(firstPoint, secondCurve.value(secondLimits[0])) >
                PlanarCurveIntersections.#distanceSquared(firstPoint, secondCurve.value(secondLimits[1]))
            const secondDirected = reversed ? secondLimits.toReversed() : secondLimits
            const first = PlanarCurveIntersections.#refineTangentEndpoint(
                context,
                [firstLimits[0], secondDirected[0]],
                firstRange,
                secondRange,
                firstLimits,
                secondLimits
            )
            if (
                Math.abs(first[0] - firstLimits[1]) <= PlanarCurveIntersections.#PARAMETER_TOLERANCE ||
                Math.abs(first[1] - secondDirected[1]) <= PlanarCurveIntersections.#PARAMETER_TOLERANCE
            ) {
                PlanarCurveIntersections.#insertPoint(result.points, first, context)
            } else {
                const last = PlanarCurveIntersections.#refineTangentEndpoint(
                    context,
                    [firstLimits[1], secondDirected[1]],
                    firstRange,
                    secondRange,
                    firstLimits,
                    secondLimits
                )
                const segment = [first[0], last[0], first[1], last[1]]
                context.segmentPositions.set(segment, [
                    [first[2], first[3]],
                    [last[2], last[3]]
                ])
                if (context.endpointStates) {
                    context.segmentOpposite.set(segment, PlanarCurveIntersections.#computedSegmentOpposite(context, last))
                }
                result.segments.push(segment)
            }
        }
    }

    /**
     * Converts one-based segment occurrences into continuous curve parameters.
     * @param {object} polygon Input polygon supplying `parameters`.
     * @param {{ segmentIndex: unknown, parameter: unknown }} occurrence Input occurrence supplying `segmentIndex`, `parameter`.
     * @returns {number} Value.
     */
    static #polygonParameter(polygon, occurrence) {
        let index = occurrence.segmentIndex
        let fraction = occurrence.parameter
        const count = polygon.parameters.length
        if (index > count - 1) {
            index = count - 1
            fraction = 1
        }
        if (index <= 0) {
            index = 1
            fraction = 0
        }
        return polygon.parameters[index - 1] + fraction * (polygon.parameters[index] - polygon.parameters[index - 1])
    }

    /**
     * Builds the exact-intersection starting parameter and its neighboring segment bounds.
     * @param {object} polygon Input polygon supplying `parameters`.
     * @param {object} occurrence Input occurrence supplying `segmentIndex`, `parameter`.
     * @returns {{ seed: unknown, index: unknown, lower: unknown, upper: unknown }} Value.
     */
    static #sectionSearch(polygon, occurrence) {
        let index = occurrence.segmentIndex
        let fraction = occurrence.parameter
        const count = polygon.parameters.length - 1
        if (index >= count && fraction === 0) {
            index -= 1
            fraction = 1
        }
        if (index <= 0) {
            index = 1
            fraction = 0
        }
        return {
            seed: PlanarCurveIntersections.#polygonParameter(polygon, { segmentIndex: index, parameter: fraction }),
            index,
            lower: index <= 2 ? polygon.parameters[0] : polygon.parameters[index - 2],
            upper: index >= count - 2 ? polygon.parameters.at(-1) : polygon.parameters[index + 1]
        }
    }

    /**
     * Projects a tangent-zone endpoint onto its companion curve with the side-selection rule.
     * @param {object} context Context retained across evaluations of this operation with `lineConicFallback`, `firstCurve`, `secondCurve`.
     * @param {number[]} parameters Parameters used by the operation.
     * @param {unknown} firstRange First range used by the operation.
     * @param {unknown} secondRange Second range used by the operation.
     * @param {number[]} firstLimits First limits used by the operation.
     * @param {number[]} secondLimits Second limits used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static #refineTangentEndpoint(context, parameters, firstRange, secondRange, firstLimits, secondLimits) {
        const firstState = context.firstCurve.derivatives(parameters[0])
        const secondState = context.secondCurve.derivatives(parameters[1])
        const firstPoint = firstState.point
        const secondPoint = secondState.point
        const point = PlanarCurveIntersections.#makeIntersectionPoint(context, parameters, firstPoint, secondPoint)
        context.endpointStates?.set(point, [firstState, secondState])
        const projectSecond =
            (point[2] !== 1 && point[3] === 1) ||
            ((!context.lineConicFallback || point[2] === point[3]) && firstLimits[1] - firstLimits[0] > secondLimits[1] - secondLimits[0])
        if (point[2] === 1 && point[3] !== 1) {
            point[0] = projectPlanarCurveParameter(context.firstCurve, secondPoint, ...firstRange, !context.lineConicFallback)
        } else if (projectSecond) {
            point[1] = projectPlanarCurveParameter(context.secondCurve, firstPoint, ...secondRange, !context.lineConicFallback)
        } else {
            point[0] = projectPlanarCurveParameter(context.firstCurve, secondPoint, ...firstRange, !context.lineConicFallback)
        }
        return point
    }

    /**
     * Classifies an intersection point against the original domain endpoints.
     * @param {object} context Context retained across evaluations of this operation with `tolerance`, `firstCurve`, `firstRange`.
     * @param {unknown} parameters Parameters used by the operation.
     * @param {unknown} firstPoint First point used by the operation.
     * @param {unknown} secondPoint Second point used by the operation.
     * @returns {number[]} Intersection point.
     */
    static #makeIntersectionPoint(context, parameters, firstPoint, secondPoint) {
        return [
            ...parameters,
            PlanarCurveIntersections.#classifyParameter(context.firstCurve, context.firstRange, firstPoint, context.tolerance),
            PlanarCurveIntersections.#classifyParameter(context.secondCurve, context.secondRange, secondPoint, context.tolerance)
        ]
    }

    /**
     * Returns Head=0, Middle=1, or End=2 from geometric endpoint tolerance.
     * @param {object} curve Curve descriptor with the parameterization used by this operation with `value`.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @param {unknown} point Point used for this evaluation or geometric test.
     * @param {number} tolerance Comparison tolerance in the same space as the tested values.
     * @returns {number} Value.
     */
    static #classifyParameter(curve, range, point, tolerance) {
        if (Math.sqrt(PlanarCurveIntersections.#distanceSquared(point, curve.value(range[0]))) <= tolerance) {
            return 0
        }
        return Math.sqrt(PlanarCurveIntersections.#distanceSquared(point, curve.value(range[1]))) <= tolerance ? 2 : 1
    }

    /**
     * Inserts points after checking both position and transition equality.
     * @param {never[]} points Input points supplying `splice`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {object|undefined} context Context retained across evaluations of this operation with `transitions`.
     * @returns {void}
     */
    static #insertPoint(points, point, context) {
        let insertion = points.length
        for (let index = 0; index < points.length; index += 1) {
            const candidate = points[index]
            const atOrAfter = candidate[0] >= point[0]
            if (atOrAfter) {
                insertion = index
            }
            if (
                Math.abs(point[0] - candidate[0]) < 1e-8 &&
                Math.abs(point[1] - candidate[1]) < 1e-8 &&
                point[2] === candidate[2] &&
                point[3] === candidate[3] &&
                CurveIntersectionTransitions.equal(
                    context.transitions.get(point) ?? CurveIntersectionTransitions.resolve(context, point),
                    context.transitions.get(candidate) ?? CurveIntersectionTransitions.resolve(context, candidate)
                )
            ) {
                return
            }
            if (atOrAfter) {
                break
            }
        }
        points.splice(insertion, 0, point)
    }

    /**
     * Computes the overlap segment's orientation from its final tangents.
     * The original endpoint tangents precede projection; the solver retries second derivative at the
     * projected parameters only when the first derivative transition is tangent or degenerate.
     * @param {object} context Curve adaptors and retained endpoint derivatives.
     * @param {number[]} projected Projected final endpoint parameters.
     * @returns {boolean} Whether the two segment tangents oppose one another.
     */
    static #computedSegmentOpposite(context, projected) {
        const [firstState, secondState] = context.endpointStates.get(projected)
        let a = firstState.d1
        let b = secondState.d1
        const am = Math.sqrt(a[0] * a[0] + a[1] * a[1])
        const bm = Math.sqrt(b[0] * b[0] + b[1] * b[1])
        const cross = a[0] * b[1] - a[1] * b[0]
        // Classify transitions independently of the distance and deflection tolerances.
        if (am <= 1e-12 || bm <= 1e-12 || Math.abs(cross) <= 1e-8 * (am * bm)) {
            const first = context.firstCurve.derivatives(projected[0])
            const second = context.secondCurve.derivatives(projected[1])
            a = first.d1[0] * first.d1[0] + first.d1[1] * first.d1[1] <= 1e-12 ? first.d2 : first.d1
            b = second.d1[0] * second.d1[0] + second.d1[1] * second.d1[1] <= 1e-12 ? second.d2 : second.d1
        }
        return !(a[0] * b[0] + a[1] * b[1] > 0)
    }

    /**
     * Applies position validation to interval-local Head and End positions.
     * @param {number[]} point Intersection parameters and position enums.
     * @param {number[]} firstRange Full first adaptor domain.
     * @param {number[]} secondRange Full second adaptor domain.
     * @returns {void}
     */
    static #remapCompositePosition(point, firstRange, secondRange) {
        for (const [axis, range] of [
            [0, firstRange],
            [1, secondRange]
        ]) {
            const parameter = point[axis]
            if (
                point[axis + 2] !== 1 &&
                Math.abs(parameter - range[0]) >= 1e-8 &&
                Math.abs(parameter - range[1]) >= 1e-8 &&
                parameter > range[0] &&
                parameter < range[1]
            ) {
                point[axis + 2] = 1
            }
        }
    }

    /**
     * Appends and joins composite intersector overlap segments.
     * @param {object} context Aggregated intersector state.
     * @param {object} local Interval-local intersector state.
     * @param {number[]} segment Interval-local overlap parameters.
     * @param {number[]} firstRange Full first adaptor domain.
     * @param {number[]} secondRange Full second adaptor domain.
     * @returns {void}
     */
    static #mergeCompositeSegment(context, local, segment, firstRange, secondRange) {
        const position = local.segmentPositions.get(segment)
        const opposite = local.segmentOpposite.get(segment)
        const first = [segment[0], segment[2], ...position[0]]
        const last = [segment[1], segment[3], ...position[1]]
        PlanarCurveIntersections.#remapCompositePosition(first, firstRange, secondRange)
        PlanarCurveIntersections.#remapCompositePosition(last, firstRange, secondRange)
        /**
         * Compares both parameters using the overlap tolerance.
         * @param {unknown[]} a First sequence in the calculation.
         * @param {unknown[]} b Second sequence in the calculation.
         * @returns {boolean} Whether the operation succeeds.
         */
        const equal = (a, b) => Math.abs(a[0] - b[0]) < 1e-8 && Math.abs(a[1] - b[1]) < 1e-8
        let a = first
        let b = last
        let modified = false
        for (let index = 0; index < context.result.segments.length && !modified; index += 1) {
            const current = context.result.segments[index]
            if (context.segmentOpposite.get(current) !== opposite) {
                continue
            }
            const positions = context.segmentPositions.get(current)
            const p = [current[0], current[2], ...positions[0]]
            const q = [current[1], current[3], ...positions[1]]
            if (equal(first, q)) {
                a = p
                b = last
                modified = true
            } else if (equal(last, p)) {
                a = first
                b = q
                modified = true
            }
            if (equal(first, p)) {
                a = q
                b = last
                modified = true
            } else if (equal(last, q)) {
                a = first
                b = p
                modified = true
            }
            if (modified) {
                const replacement = [a[0], b[0], a[1], b[1]]
                context.segmentPositions.set(replacement, [
                    [a[2], a[3]],
                    [b[2], b[3]]
                ])
                context.segmentOpposite.set(replacement, opposite)
                context.result.segments[index] = replacement
            }
        }
        if (!modified) {
            const added = [a[0], b[0], a[1], b[1]]
            context.segmentPositions.set(added, [
                [a[2], a[3]],
                [b[2], b[3]]
            ])
            context.segmentOpposite.set(added, opposite)
            context.result.segments.push(added)
        } else {
            context.result.points = context.result.points.filter(
                (point) =>
                    !(
                        point[0] >= Math.min(a[0], b[0]) &&
                        point[0] <= Math.max(a[0], b[0]) &&
                        point[1] >= Math.min(a[1], b[1]) &&
                        point[1] <= Math.max(a[1], b[1])
                    )
            )
        }
    }

    /**
     * Checks the four ordered pairs of domain endpoints.
     *
     * Endpoint pairs are tested against the original domain, and segment position is
     * captured before the loop. Distinct original tangents can retain multiple
     * points at the same snapped parameters with different transitions.
     *
     * @param {object} context Current curve intersection and transition state.
     * @returns {void}
     * @private
     */
    static #appendEndpointIntersections(context) {
        const { firstCurve, secondCurve, firstRange, secondRange, tolerance, result } = context
        const endpoints = [firstRange.map((t) => firstCurve.value(t)), secondRange.map((t) => secondCurve.value(t))]
        let posSegment = 0
        /**
         * Records the Head/End combination for a point or segment endpoint.
         * @param {unknown} a First operand in the calculation.
         * @param {unknown} b Second operand in the calculation.
         * @returns {void}
         */
        const addPosition = (a, b) => {
            if (a !== 1 && b !== 1) {
                posSegment |= a === 0 ? (b === 0 ? 1 : 2) : b === 0 ? 4 : 8
            }
        }
        for (const p of result.points) {
            addPosition(p[2], p[3])
        }
        for (const segment of result.segments) {
            for (const [first, second] of context.segmentPositions.get(segment)) {
                addPosition(first, second)
            }
        }
        for (const tu of firstRange) {
            for (const tv of secondRange) {
                const p1 = firstCurve.derivatives(tu).point
                const p2 = secondCurve.derivatives(tv).point
                let u = tu
                let v = tv
                let pos1 = 1
                let pos2 = 1
                if (Math.sqrt(PlanarCurveIntersections.#distanceSquared(p2, endpoints[0][0])) <= tolerance) {
                    pos1 = 0
                    u = firstRange[0]
                } else if (Math.sqrt(PlanarCurveIntersections.#distanceSquared(p2, endpoints[0][1])) <= tolerance) {
                    pos1 = 2
                    u = firstRange[1]
                } else if (Math.sqrt(PlanarCurveIntersections.#distanceSquared(p1, endpoints[1][0])) <= tolerance) {
                    pos2 = 0
                    v = secondRange[0]
                } else if (Math.sqrt(PlanarCurveIntersections.#distanceSquared(p1, endpoints[1][1])) <= tolerance) {
                    pos2 = 2
                    v = secondRange[1]
                }
                if (pos1 === 1 && pos2 === 1) {
                    continue
                }
                if (pos1 === 1) {
                    if (Math.abs(u - firstRange[0]) <= PlanarCurveIntersections.#PARAMETER_TOLERANCE) {
                        pos1 = 0
                    } else if (Math.abs(u - firstRange[1]) <= PlanarCurveIntersections.#PARAMETER_TOLERANCE) {
                        pos1 = 2
                    }
                }
                if (pos2 === 1) {
                    if (Math.abs(v - secondRange[0]) <= PlanarCurveIntersections.#PARAMETER_TOLERANCE) {
                        pos2 = 0
                    } else if (Math.abs(v - secondRange[1]) <= PlanarCurveIntersections.#PARAMETER_TOLERANCE) {
                        pos2 = 2
                    }
                }
                const bit = pos1 === 0 ? (pos2 === 0 ? 1 : pos2 === 2 ? 2 : 0) : pos1 === 2 ? (pos2 === 0 ? 4 : pos2 === 2 ? 8 : 0) : 0
                if (bit && posSegment & bit) {
                    continue
                }
                const point = [u, v, pos1, pos2]
                context.transitions.set(point, CurveIntersectionTransitions.resolve(context, [tu, tv, pos1, pos2]))
                PlanarCurveIntersections.#insertPoint(result.points, point, context)
            }
        }
    }

    /**
     * Evaluates 2D point squared-distance arithmetic.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distanceSquared(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        return x * x + y * y
    }
}
