import { bsplineCompactKnotCount, BsplineKnotInsertion } from '../curves/bspline-knots.mjs'
import { createPlanarCurveExtremaFunction } from '../planar/geometry/conic-geometry.mjs'
import { solveScalarFunctionRoot } from '../numeric/scalar-roots.mjs'

/**
 * Locates a tangent-zone endpoint and refines it by projection onto a 2D curve.
 * The initial lattice excludes its last point. Refine the chosen parameter by
 * searching the full adaptor domain for a local minimum of the distance.
 *
 * @param {object} curve Curve adaptor exposing value and derivatives.
 * @param {number[]} point Target UV point.
 * @param {number} lower Initial search lower bound.
 * @param {number} upper Initial search upper bound.
 * @param {boolean} [compactKnots=true] Use the compact periodic basis knot count.
 * @returns {number} Ordered locally projected parameter or its locator seed.
 */
export function projectPlanarCurveParameter(curve, point, lower, upper, compactKnots = true) {
    const count = resolveLocatorSampleCount(curve, compactKnots)
    const domainLower = Math.min(...curve.domain)
    const domainUpper = Math.max(...curve.domain)
    const first = Math.min(lower, upper)
    const last = Math.max(lower, upper)
    lower = first < domainLower - Number.EPSILON ? domainLower : first
    upper = last > domainUpper + Number.EPSILON ? domainUpper : last
    const step = (upper - lower) / (count - 1)
    let parameter = lower
    let seed = 0
    let minimum = Number.MAX_VALUE
    for (let index = 1; index < count; index += 1) {
        const sample = curve.value(parameter)
        const x = sample[0] - point[0]
        const y = sample[1] - point[1]
        const distance = x * x + y * y
        if (distance < minimum) {
            minimum = distance
            seed = parameter
        }
        parameter += step
    }
    // The search uses one full-domain projection attempt. A failed
    // full-domain root returns the lattice seed without searching adjacent spans.
    const extrema = createPlanarCurveExtremaFunction(curve, point)
    const root = solveScalarFunctionRoot(extrema, seed, curve.domain)
    if (root === null) {
        return seed
    }
    // The scalar solver captures the state before evaluating the residual at the final root. The
    // extrema parameter therefore follows the retained function evaluation state.
    const parameterOnCurve = extrema.parameter
    const final = extrema.values(parameterOnCurve)
    return final && Math.abs(final.value) < 1e-7 && final.derivative > 0 ? parameterOnCurve : seed
}

/**
 * Resolves the untrimmed 2D curve adaptor sample count used by the point locator.
 * @param {object} curve Curve descriptor with the parameterization used by this operation with `basisCurve`, `domain`, `controlPoints`.
 * @param {boolean} [compactKnots=true] Whether to compact knots.
 * @returns {2|number|20} Locator sample count.
 */
function resolveLocatorSampleCount(curve, compactKnots = true) {
    if (curve.type === 'line') {
        return 2
    }
    if (curve.type === 'bezier_curve') {
        return Math.min(300, 3 + curve.controlPoints.length)
    }
    if (curve.type === 'offset_curve' || curve.type === 'trimmed_curve') {
        return Math.max(20, curve.basisCurve ? resolveLocatorSampleCount(curve.basisCurve) : 20)
    }
    if (curve.type === 'bspline_curve') {
        return Math.max(
            2,
            Math.min(300, (compactKnots ? bsplineCompactKnotCount(curve) : new Set(curve.knotVector).size) * curve.degree)
        )
    }
    if (curve.type === 'circle' && curve.radius > 1) {
        return Math.max(20, Math.trunc((curve.domain[1] - curve.domain[0]) / 0.283079))
    }
    return 20
}

// Parameter tolerance and maximum number of chord subdivisions.
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9
const MAX_SEARCH_COUNT = 16

/**
 * Searches the bounded chord intervals for an intersection.
 * @param {object} first First parametric curve adaptor.
 * @param {number[]} firstRange Original first polygon segment.
 * @param {object} second Second parametric curve adaptor.
 * @param {number[]} secondRange Original second polygon segment.
 * @param {number} tolerance Intersection tolerance.
 * @param {number[]} initial Solver's last root.
 * @param {number} distance Separation at the last root.
 * @returns {number[]} Best parameter pair, including the initial pair when unchanged.
 */
export function findIntersectionFallback(first, firstRange, second, secondRange, tolerance, initial, distance) {
    const state = { count: 0, distance, parameters: initial }
    search(first, firstRange[0], firstRange[1], second, secondRange[0], secondRange[1], tolerance, state)
    return state.parameters
}

/**
 * Searches one pair of polygon spans in traversal order and retains the closest chord samples.
 * @param {object} first First operand with `value`.
 * @param {number} firstStart First start used by the operation.
 * @param {number} firstEnd First end used by the operation.
 * @param {object} second Second operand with `value`.
 * @param {number} secondStart Second start used by the operation.
 * @param {number} secondEnd Second end used by the operation.
 * @param {number} tolerance Comparison tolerance in the same space as the tested values.
 * @param {{ count: number, distance: number, parameters: number[] }} state Working state shared by this operation.
 * @returns {void} Updates the supplied state.
 */
function search(first, firstStart, firstEnd, second, secondStart, secondEnd, tolerance, state) {
    state.count += 1
    const firstTolerance = Math.max(100 * BsplineKnotInsertion.knotComparisonEpsilon(Math.max(Math.abs(firstStart), Math.abs(firstEnd))), PARAMETRIC_COINCIDENCE_TOLERANCE)
    const secondTolerance = Math.max(100 * BsplineKnotInsertion.knotComparisonEpsilon(Math.max(Math.abs(secondStart), Math.abs(secondEnd))), PARAMETRIC_COINCIDENCE_TOLERANCE)
    const firstA = first.value(firstStart)
    const firstB = first.value(firstEnd)
    const secondA = second.value(secondStart)
    const secondB = second.value(secondEnd)
    const gap = tolerance + tolerance
    for (let axis = 0; axis < 2; axis += 1) {
        if (
            Math.min(firstA[axis], firstB[axis]) - Math.max(secondA[axis], secondB[axis]) > gap ||
            Math.min(secondA[axis], secondB[axis]) - Math.max(firstA[axis], firstB[axis]) > gap
        ) {
            state.count -= 1
            return
        }
    }
    const toleranceSquared = tolerance * tolerance
    const firstSmall = firstEnd - firstStart <= firstTolerance || squaredDistance(firstA, firstB) / 4 <= toleranceSquared
    const secondSmall = secondEnd - secondStart <= secondTolerance || squaredDistance(secondA, secondB) / 4 <= toleranceSquared
    if ((firstSmall && secondSmall) || state.count > MAX_SEARCH_COUNT) {
        const firstPoints = [firstA, [(firstA[0] + firstB[0]) / 2, (firstA[1] + firstB[1]) / 2], firstB]
        const secondPoints = [secondA, [(secondA[0] + secondB[0]) / 2, (secondA[1] + secondB[1]) / 2], secondB]
        let squared = Number.MAX_VALUE
        let firstIndex = -1
        let secondIndex = -1
        for (let i = 0; i < 3; i += 1) {
            for (let j = 0; j < 3; j += 1) {
                const candidate = squaredDistance(firstPoints[i], secondPoints[j])
                if (candidate < squared) {
                    squared = candidate
                    firstIndex = i
                    secondIndex = j
                }
            }
        }
        const candidate = Math.sqrt(squared)
        if (state.distance > candidate) {
            state.distance = candidate
            state.parameters = [
                firstIndex === 0 ? firstStart : firstIndex === 1 ? (firstStart + firstEnd) / 2 : firstEnd,
                secondIndex === 0 ? secondStart : secondIndex === 1 ? (secondStart + secondEnd) / 2 : secondEnd
            ]
        }
        state.count -= 1
        return
    }
    // The solver leaves the shared counter incremented on subdivided calls; only
    // rejected and terminal branches decrement it before returning.
    if (firstSmall) {
        const middle = (secondEnd + secondStart) / 2
        search(first, firstStart, firstEnd, second, secondStart, middle, tolerance, state)
        search(first, firstStart, firstEnd, second, middle, secondEnd, tolerance, state)
    } else if (secondSmall) {
        const middle = (firstEnd + firstStart) / 2
        search(first, firstStart, middle, second, secondStart, secondEnd, tolerance, state)
        search(first, middle, firstEnd, second, secondStart, secondEnd, tolerance, state)
    } else {
        const firstMiddle = (firstEnd + firstStart) / 2
        const secondMiddle = (secondEnd + secondStart) / 2
        search(first, firstStart, firstMiddle, second, secondStart, secondMiddle, tolerance, state)
        search(first, firstStart, firstMiddle, second, secondMiddle, secondEnd, tolerance, state)
        search(first, firstMiddle, firstEnd, second, secondStart, secondMiddle, tolerance, state)
        search(first, firstMiddle, firstEnd, second, secondMiddle, secondEnd, tolerance, state)
    }
}

/**
 * Computes squared 2D distance in component order.
 * @param {unknown[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function squaredDistance(first, second) {
    const x = first[0] - second[0]
    const y = first[1] - second[1]
    return x * x + y * y
}

/**
 * Builds the two polylines used by polyline intersection, including its
 * asymmetric reciprocal bounding-box refinement and recursive sample counts.
 *
 * @param {object} firstCurve Curve adaptor with value(parameter) and spline metadata.
 * @param {number[]} firstRange First trim interval.
 * @param {object} secondCurve Second curve adaptor.
 * @param {number[]} secondRange Second trim interval.
 * @param {number} [iteration=0] Tangent-zone recursion depth.
 * @param {number} [tolerance=1e-10] Intersection tolerance.
 * @param {boolean} [compactKnots=true] Use the compact periodic basis knot count.
 * @param {CurvePolygonLatticeCache|null} [lattices=null] Initial lattices of the
 * owning wire operation, read and extended here; null samples every polygon afresh.
 * @returns {{first: object, second: object}} Polygon descriptors.
 */
export function prepareCurveIntersectionPolygons(
    firstCurve,
    firstRange,
    secondCurve,
    secondRange,
    iteration = 0,
    tolerance = 1e-10,
    compactKnots = true,
    lattices = null
) {
    const firstCount = resolveSampleCount(firstCurve, firstRange, iteration, compactKnots)
    const secondCount = resolveSampleCount(secondCurve, secondRange, iteration, compactKnots)
    const first = new IntersectionPolygon(firstCurve, firstCount, firstRange, tolerance, lattices)
    const second = new IntersectionPolygon(secondCurve, secondCount, secondRange, tolerance, lattices)
    if (first.deflection > tolerance && second.deflection > tolerance) {
        const sum = Math.max(first.deflection, tolerance) + Math.max(second.deflection, tolerance)
        if (secondCount > firstCount) {
            second.computeWithBox(first.bounds)
            first.deflection = sum
            first.computeWithBox(second.bounds)
        } else {
            first.computeWithBox(second.bounds)
            second.deflection = sum
            second.computeWithBox(first.bounds)
        }
    }
    if (first.deflection < tolerance) {
        first.deflection = tolerance
    }
    if (second.deflection < tolerance) {
        second.deflection = tolerance
    }
    return {
        first: first.toDescriptor(),
        second: second.toDescriptor(),
        firstCount,
        secondCount,
        /**
         * Reconstructs the first curve polygon without reduced sampling.
         * @returns {{ points: unknown[], parameters: unknown[], deflection: number, bounds: { min: number[], max: number[], gap: number, void: boolean }, closed: boolean }} Value.
         */
        fullFirst: () => new IntersectionPolygon(firstCurve, firstCount, firstRange, tolerance, lattices).toDescriptor(),
        /**
         * Reconstructs the second curve polygon without reduced sampling.
         * @returns {{ points: unknown[], parameters: unknown[], deflection: number, bounds: { min: number[], max: number[], gap: number, void: boolean }, closed: boolean }} Value.
         */
        fullSecond: () => new IntersectionPolygon(secondCurve, secondCount, secondRange, tolerance, lattices).toDescriptor()
    }
}

/**
 * Stores the 2D polygon points by index and tracks their chordal deflection.
 * Its midpoint insertion retains original array indices because the solver
 * capacity limit is based on the largest allocated index, not the visible size.
 */
class IntersectionPolygon {
    #curve
    #pointPool = []
    #parameterPool = []
    /** Whether both pools still belong to a shared lattice and must be copied before a write. */
    #sharedPools = false
    #indices = []
    #capacity
    /** @type {{min: number[], max: number[], gap: number, void: boolean}} */
    #bounds
    /** @type {number} */
    #deflection

    /**
     * Creates the initial uniform parameter lattice, or restores the identical lattice recorded by the owning operation.
     * @param {object} curve Curve adaptor whose `value(parameter)` returns a new UV point for each call.
     * @param {number} count Requested lattice node count; at least three nodes are sampled.
     * @param {number[]} range Increasing trim interval `[first, last]`.
     * @param {number} tolerance Intersection tolerance; one hundredth of it, capped at 1e-9, floors the deflection.
     * @param {CurvePolygonLatticeCache|null} [lattices=null] Lattices of the owning
     * wire operation. A miss records this lattice there; a hit performs no curve evaluation.
     */
    constructor(curve, count, range, tolerance, lattices = null) {
        this.#curve = curve
        count = Math.max(3, count)
        this.#capacity = count * 2
        const retained = lattices === null ? null : lattices.find(curve, count, range, tolerance)
        if (retained !== null) {
            this.#restore(retained)
            return
        }
        this.#bounds = IntersectionPolygon.#createEmptyBox()
        this.#deflection = Math.min(1e-9, tolerance / 100)
        const step = (range[1] - range[0]) / (count - 1)
        let parameter = range[0]
        for (let index = 0; index < count; index += 1) {
            const point = curve.value(parameter)
            this.#pointPool.push(point)
            this.#parameterPool.push(parameter)
            this.#indices.push(index)
            IntersectionPolygon.#addToBox(this.#bounds, point)
            parameter += step
        }
        parameter = range[0] + step * 0.5
        for (let index = 0; index < count - 1; index += 1) {
            const midpoint = curve.value(parameter)
            this.#deflection = Math.max(
                this.#deflection,
                IntersectionPolygon.#lineDistance(midpoint, this.#pointPool[index], this.#pointPool[index + 1])
            )
            parameter += step
        }
        IntersectionPolygon.#enlargeBox(this.#bounds, this.#deflection * 1.5)
        if (lattices !== null) {
            // The pools become the shared lattice; this instance copies them before its first write.
            this.#sharedPools = true
            lattices.store(curve, {
                count,
                first: range[0],
                last: range[1],
                tolerance,
                points: this.#pointPool,
                parameters: this.#parameterPool,
                min: this.#bounds.min.slice(),
                max: this.#bounds.max.slice(),
                gap: this.#bounds.gap,
                empty: this.#bounds.void,
                deflection: this.#deflection
            })
        }
    }

    /**
     * Adopts a recorded constructor state: the shared pools, every lattice index and an independent box.
     * The paired polygon later enlarges or replaces the box, so it never aliases the lattice record.
     * @param {import('./types.mjs').CurvePolygonLattice} lattice Lattice recorded for the same curve, count, interval and tolerance.
     * @returns {void}
     */
    #restore(lattice) {
        this.#pointPool = lattice.points
        this.#parameterPool = lattice.parameters
        this.#sharedPools = true
        const indices = new Array(lattice.count)
        for (let index = 0; index < lattice.count; index += 1) {
            indices[index] = index
        }
        this.#indices = indices
        this.#bounds = { min: lattice.min.slice(), max: lattice.max.slice(), gap: lattice.gap, void: lattice.empty }
        this.#deflection = lattice.deflection
    }

    /**
     * Gives this polygon private pools before computeWithBox stores a midpoint over a lattice slot.
     * @returns {void}
     */
    #ownPools() {
        if (this.#sharedPools) {
            this.#pointPool = this.#pointPool.slice()
            this.#parameterPool = this.#parameterPool.slice()
            this.#sharedPools = false
        }
    }

    /**
     * Reads the enclosing box used to clip the paired curve polygon.
     * @returns {{min: number[], max: number[], gap: number, void: boolean}} Live bounds for the current samples.
     */
    get bounds() {
        return this.#bounds
    }

    /**
     * Reads the linear deflection estimated from the current samples.
     * @returns {number} Deflection in the polygon's 2D coordinate units.
     */
    get deflection() {
        return this.#deflection
    }

    /**
     * Sets the polygon error estimate while preserving the bounding box's largest gap.
     * @param {number} value Linear deflection in the polygon’s 2D coordinate units.
     * @returns {void}
     */
    set deflection(value) {
        this.#deflection = value
        IntersectionPolygon.#enlargeBox(this.#bounds, value)
    }

    /**
     * Clips irrelevant polygon spans and inserts midpoint refinement samples.
     * @param {{ min: number[], max: number[], gap: number, void: boolean }} other Input other supplying `gap`, `min`, `max`.
     * @returns {void}
     */
    computeWithBox(other) {
        if (IntersectionPolygon.#boxesAreDisjoint(this.#bounds, other)) {
            this.#indices = this.#indices.slice(0, 2)
            this.#bounds = IntersectionPolygon.#createEmptyBox()
            return
        }
        const clip = {
            min: other.min.map((value) => value - other.gap - this.#deflection),
            max: other.max.map((value) => value + other.gap + this.#deflection)
        }
        let maximumIndex = 0
        const retained = []
        let previousRegion = IntersectionPolygon.#classifyRegion(this.#pointPool[this.#indices[0]], clip)
        for (let index = 1; index < this.#indices.length; index += 1) {
            const region = IntersectionPolygon.#classifyRegion(this.#pointPool[this.#indices[index]], clip)
            if ((region & previousRegion) === 0) {
                if (retained.at(-1) !== this.#indices[index - 1]) {
                    retained.push(this.#indices[index - 1])
                }
                retained.push(this.#indices[index])
                maximumIndex = Math.max(maximumIndex, this.#indices[index])
            }
            previousRegion = region
        }
        if (retained.length === 1) {
            this.#indices = this.#indices.slice(0, 2)
            this.#bounds = IntersectionPolygon.#createEmptyBox()
        } else {
            this.#indices = retained
            this.#bounds = IntersectionPolygon.#createEmptyBox()
            if (retained.length) {
                IntersectionPolygon.#addToBox(this.#bounds, this.#pointPool[retained[0]])
            }
            let ratio
            let passes = 0
            do {
                passes += 1
                const nextDeflection = this.#deflection
                for (let index = 1; index < this.#indices.length; index += 1) {
                    const currentId = this.#indices[index]
                    const previousId = this.#indices[index - 1]
                    const current = this.#pointPool[currentId]
                    const previous = this.#pointPool[previousId]
                    IntersectionPolygon.#addToBox(this.#bounds, current)
                    if (
                        (IntersectionPolygon.#classifyRegion(current, clip) &
                            IntersectionPolygon.#classifyRegion(previous, clip)) !==
                        0
                    ) {
                        continue
                    }
                    const parameter = 0.5 * (this.#parameterPool[currentId] + this.#parameterPool[previousId])
                    const midpoint = this.#curve.value(parameter)
                    const distance = IntersectionPolygon.#lineDistance(midpoint, previous, current)
                    if (maximumIndex < this.#capacity - 2 && distance > this.#deflection * 0.5) {
                        this.#ownPools()
                        maximumIndex += 1
                        this.#indices.splice(index, 0, maximumIndex)
                        this.#pointPool[maximumIndex] = midpoint
                        this.#parameterPool[maximumIndex] = parameter
                        // The solver computes the quarter-point deflection here but does not
                        // accumulate it into updated deflection. Preserve that update sequence.
                        const quarterParameter = 0.5 * (parameter + this.#parameterPool[this.#indices[index - 1]])
                        IntersectionPolygon.#lineDistance(this.#curve.value(quarterParameter), previous, midpoint)
                        index -= 1
                    }
                }
                ratio = nextDeflection ? this.#deflection / nextDeflection : 10
                this.#deflection = nextDeflection
            } while (ratio < 3 && passes < 3 && maximumIndex < this.#capacity - 3)
        }
        this.#deflection *= 1.5
        IntersectionPolygon.#enlargeBox(this.#bounds, this.#deflection)
    }

    /**
     * Returns the plain polygon contract shared with polygon-pair interference.
     * @returns {{ points: unknown[], parameters: unknown[], deflection: number, bounds: { min: number[], max: number[], gap: number, void: boolean }, closed: boolean }} Value.
     */
    toDescriptor() {
        return {
            points: this.#indices.map((index) => this.#pointPool[index]),
            parameters: this.#indices.map((index) => this.#parameterPool[index]),
            deflection: this.#deflection,
            bounds: this.#bounds,
            closed: false
        }
    }

    /**
     * Creates the empty 2D bounding box state.
     * @returns {{ min: number[], max: number[], gap: number, void: boolean }} Empty box.
     */
    static #createEmptyBox() {
        return { min: [Infinity, Infinity], max: [-Infinity, -Infinity], gap: 0, void: true }
    }

    /**
     * Accumulates a point without changing the box gap.
     * @param {{ min: number[], max: number[], gap: number, void: boolean }} box Input box supplying `min`, `max`, `void`.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {void}
     */
    static #addToBox(box, point) {
        for (let axis = 0; axis < 2; axis += 1) {
            box.min[axis] = Math.min(box.min[axis], point[axis])
            box.max[axis] = Math.max(box.max[axis], point[axis])
        }
        box.void = false
    }

    /**
     * Expands the 2D bounding box using the maximum margin across updates.
     * @param {{ min: number[], max: number[], gap: number, void: boolean }} box Input box supplying `gap`.
     * @param {number} gap Gap used by the operation.
     * @returns {void}
     */
    static #enlargeBox(box, gap) {
        box.gap = Math.max(box.gap, Math.abs(gap))
    }

    /**
     * Tests two boxes using their accumulated gaps.
     * @param {{ min: number[], max: number[], gap: number, void: boolean }} first First sequence with `gap`, `void`, `min`.
     * @param {object} second Second operand with `gap`, `void`, `max`.
     * @returns {unknown} Value produced by the current operation.
     */
    static #boxesAreDisjoint(first, second) {
        return (
            first.void ||
            second.void ||
            [0, 1].some(
                (axis) =>
                    first.min[axis] - first.gap > second.max[axis] + second.gap ||
                    second.min[axis] - second.gap > first.max[axis] + first.gap
            )
        )
    }

    /**
     * Returns four-bit clipping-region membership.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {{ min: unknown, max: unknown }} box Input box supplying `min`, `max`.
     * @returns {number} Value.
     */
    static #classifyRegion(point, box) {
        return (point[0] < box.min[0] ? 1 : point[0] > box.max[0] ? 2 : 0) | (point[1] < box.min[1] ? 4 : point[1] > box.max[1] ? 8 : 0)
    }

    /**
     * Computes the distance from a point to a line using the normalized line direction.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #lineDistance(point, first, second) {
        const x = second[0] - first[0]
        const y = second[1] - first[1]
        if (Math.abs(x) + Math.abs(y) <= 1e-12) {
            return 0
        }
        const length = Math.sqrt(x * x + y * y)
        return Math.abs((point[0] - first[0]) * (y / length) - (point[1] - first[1]) * (x / length))
    }
}

/**
 * Scales the initial and recursive intersection sample counts to the trimmed curve interval.
 * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `degree`, `knotVector`.
 * @param {number[]} range Parameter interval used by the evaluation.
 * @param {number} iteration Iteration used by the operation.
 * @param {boolean} compactKnots Whether to compact knots.
 * @param {number} [minimum=20] Minimum used by the operation.
 * @returns {number} Sample count.
 */
function resolveSampleCount(curve, range, iteration, compactKnots, minimum = 20) {
    let count = 20
    if (curve.type === 'line') {
        count = 2
    } else if (curve.type === 'bspline_curve') {
        const fullSpan = curve.domain[1] - curve.domain[0]
        if (fullSpan > 1e-9) {
            // Intersection sample count multiplies these integers
            // before applying the trim fraction; regrouping can change truncation.
            count = Math.trunc(
                (Math.abs(range[1] - range[0]) / fullSpan) *
                    ((compactKnots ? bsplineCompactKnotCount(curve) : new Set(curve.knotVector).size) * curve.degree)
            )
            count = Math.max(count, curve.degree + 1, 4)
        }
    } else if (curve.type === 'circle' && curve.radius > 1) {
        count = Math.max(count, Math.trunc(Math.abs(range[1] - range[0]) / 0.283079))
    }
    count = Math.min(count, 300)
    return iteration === 0 ? Math.max(count, minimum) : Math.trunc((5 * count * iteration) / 4)
}

/**
 * Builds the full doubled lattice used by curve intersection's single-curve overload.
 * The two-curve minimum of twenty points does not apply to this overload.
 * @param {object} curve Pcurve adaptor and B-spline metadata.
 * @param {number[]} range Retained self-intersection domain.
 * @param {number} [tolerance=1e-10] Geometric intersection tolerance.
 * @returns {object} Full sampled polygon, including its parameter lattice.
 */
export function prepareSelfIntersectionPolygon(curve, range, tolerance = 1e-10) {
    const count = 2 * resolveSampleCount(curve, range, 0, true, 0)
    const polygon = new IntersectionPolygon(curve, count, range, tolerance)
    if (polygon.deflection < tolerance) {
        polygon.deflection = tolerance
    }
    return polygon.toDescriptor()
}

/**
 * Builds the full C1 intervals exposed by the stored spline adaptor.
 *
 * Split the curve into C1 intervals at every interior knot whose
 * multiplicity reaches the degree. Distinct knots keep their first-occurrence order
 * and a negative zero knot is reported as positive zero, as a Set of the knots stores it.
 *
 * @param {{type?: string, knotVector?: number[], domain?: number[], degree?: number}|null|undefined} curve Untrimmed curve adaptor.
 * @param {number[]} range Requested intersection domain.
 * @returns {number[][]} New list of full adaptor [start, end] C1 intervals; without usable spline metadata, a new one-element list holding `range` itself.
 */
export function bsplineC1Intervals(curve, range) {
    if (
        curve?.type !== 'bspline_curve' ||
        !Array.isArray(curve.knotVector) ||
        !Array.isArray(curve.domain) ||
        !Number.isInteger(curve.degree)
    ) {
        return [range]
    }
    const knots = curve.knotVector
    const lower = curve.domain[0]
    const upper = curve.domain[1]
    const degree = curve.degree
    const count = knots.length
    const boundaries = [lower]
    if (isNondecreasingNumberList(knots)) {
        // Equal knots of a sorted vector are adjacent, so each run is one distinct
        // knot and its length is the multiplicity counted over the whole vector.
        let start = 0
        while (start < count) {
            const knot = knots[start]
            let end = start + 1
            while (end < count && knots[end] === knot) {
                end += 1
            }
            if (knot > lower && knot < upper && end - start >= degree) {
                // Adding zero maps -0 to +0 and leaves every other value unchanged.
                boundaries.push(knot + 0)
            }
            start = end
        }
    } else {
        // Unsorted, sparse or non-finite-ordered input: a Set yields each distinct knot once in first-occurrence order.
        for (const knot of new Set(knots)) {
            if (knot > lower && knot < upper && knotMultiplicity(knots, knot) >= degree) {
                boundaries.push(knot)
            }
        }
    }
    boundaries.push(upper)
    const intervals = []
    for (let index = 1; index < boundaries.length; index += 1) {
        intervals.push([boundaries[index - 1], boundaries[index]])
    }
    return intervals
}

/**
 * Tests whether every entry is a number that is not smaller than its predecessor.
 * NaN, holes and non-number entries fail the test, so runs of strictly equal values are contiguous when it passes.
 * @param {unknown[]} values Knot vector as stored on the curve descriptor.
 * @returns {boolean} Whether the list is a nondecreasing sequence of numbers; true for an empty list.
 */
function isNondecreasingNumberList(values) {
    let previous = -Infinity
    for (let index = 0; index < values.length; index += 1) {
        const value = values[index]
        if (typeof value !== 'number' || !(value >= previous)) {
            return false
        }
        previous = value
    }
    return true
}

/**
 * Counts the entries strictly equal to one knot without building a filtered copy.
 * @param {unknown[]} values Knot vector as stored on the curve descriptor.
 * @param {unknown} knot Distinct knot value taken from the same vector.
 * @returns {number} Number of entries for which `value === knot`.
 */
function knotMultiplicity(values, knot) {
    let multiplicity = 0
    for (let index = 0; index < values.length; index += 1) {
        if (values[index] === knot) {
            multiplicity += 1
        }
    }
    return multiplicity
}

/** Places interval endpoints within a periodic intersection domain. */
export class PeriodicIntersection {
    /**
     * Constructs a periodic interval in its stored parameter range.
     * @param {number} lower Lower used by the operation.
     * @param {number} upper Upper used by the operation.
     * @returns {number[]} Value produced by the current operation.
     */
    static interval(lower, upper) {
        if (upper - lower < period) {
            while (lower > period) {
                lower -= period
            }
            while (lower < 0) {
                lower += period
            }
            while (upper < lower) {
                upper += period
            }
            while (upper >= lower + period) {
                upper -= period
            }
        }
        return [lower, upper]
    }

    /**
     * Preserves the short geometric arc between the endpoints of two distinct circles.
     * @param {number} lower Lower used by the operation.
     * @param {number} upper Upper used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static shortInterval(lower, upper) {
        const range = PeriodicIntersection.interval(lower, upper)
        if (Math.abs(range[1] - range[0]) <= Math.PI) {
            return range
        }
        const result = [range[1], range[0] + period]
        if (result[0] > period) {
            result[0] -= period
            result[1] -= period
        }
        return result
    }

    /**
     * Builds the canonical open-at-a-full-turn domain while retaining any trimmed interval length.
     * @param {[number, number]} domain Current angular interval before adjusting intersections to the circle domain.
     * @returns {[number, number]} Increasing angular search interval, with a complete turn fitted to the period when necessary.
     */
    static circleIntersectionDomain([lower, upper]) {
        let length = upper - lower
        if (length >= period) {
            length = openPeriod
        }
        while (lower >= period) {
            lower -= period
        }
        while (lower < 0) {
            lower += period
        }
        return [lower, lower + length]
    }

    /**
     * Orders both intersections, including the alternate parameter at the seam.
     * @param {number[]} domain Admissible parameter range for the operation.
     * @param {unknown[]} interval Interval used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static intersect(domain, interval) {
        if (Math.abs(domain[1] - domain[0]) >= period) {
            return [PeriodicIntersection.interval(...interval)]
        }
        if (Math.abs(interval[1] - interval[0]) >= period) {
            return [PeriodicIntersection.interval(...domain)]
        }
        let [lower, upper] = interval
        while (lower <= domain[0] && upper <= domain[0]) {
            lower += period
            upper += period
        }
        while (lower >= domain[1] && upper >= domain[1]) {
            lower -= period
            upper -= period
        }
        const result = []
        appendClipped(lower, upper)
        let otherLower = lower + period
        let otherUpper = upper + period
        if (otherLower > domain[1]) {
            otherLower = lower - period
            otherUpper = upper - period
        }
        appendClipped(otherLower, otherUpper)
        return result

        /**
         * Intersects a specific periodic representative while preserving equality and signed-zero selection.
         * @param {unknown} low Low used by the operation.
         * @param {unknown} high High used by the operation.
         * @returns {void}
         */
        function appendClipped(low, high) {
            if (high < domain[0] || low > domain[1]) {
                return
            }
            result.push(PeriodicIntersection.interval(low > domain[0] ? low : domain[0], high < domain[1] ? high : domain[1]))
        }
    }

    /**
     * Moves a phase to the representative used by circle parameter wrapping.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @param {number[]} range Parameter interval used by the evaluation.
     * @returns {number} Value produced by the current on circle domain.
     */
    static normalizeOnCircleDomain(parameter, range) {
        while (parameter < range[0]) {
            parameter += period
        }
        while (parameter > range[1]) {
            parameter -= period
        }
        return parameter
    }
}

const period = Math.PI * 2
// The binary64 predecessor used by curve intersection for the open upper end of a full revolution.
const openPeriod = period - 4 * Number.EPSILON

/**
 * Retains the initial 2D curve polygon lattices built during one wire operation.
 *
 * Edge intersection check runs 2D curve intersection once per adjacent edge pair,
 * so every edge's 2D curve is sampled again for its predecessor and its successor. The uniform lattice
 * and its midpoint deflection depend only on the curve adaptor, the sample count, the trim interval
 * and the tolerance. Reciprocal box refinement starts from that lattice but never changes it.
 *
 * The owner must keep each adaptor's point evaluation a pure function of its parameter while the cache lives,
 * which holds for the retained pcurves of one wire repair pass.
 */
export class CurvePolygonLatticeCache {
    /** @type {Map<object, import('./types.mjs').CurvePolygonLattice[]>} Lattices by curve adaptor identity. */
    #byCurve = new Map()

    /**
     * Finds a lattice sampled with exactly the same inputs.
     * Parameters and tolerance compare with SameValue so that a signed zero or NaN keeps its own entry.
     * @param {object} curve Curve adaptor whose `value` produced the lattice.
     * @param {number} count Lattice node count after the minimum.
     * @param {number[]} range Trim interval `[first, last]` used for the lattice.
     * @param {number} tolerance Intersection tolerance.
     * @returns {import('./types.mjs').CurvePolygonLattice|null} Shared read-only lattice, or null when none was recorded.
     */
    find(curve, count, range, tolerance) {
        const lattices = this.#byCurve.get(curve)
        if (lattices === undefined) {
            return null
        }
        const first = range[0]
        const last = range[1]
        for (let index = 0; index < lattices.length; index += 1) {
            const lattice = lattices[index]
            if (
                lattice.count === count &&
                sameValue(lattice.first, first) &&
                sameValue(lattice.last, last) &&
                sameValue(lattice.tolerance, tolerance)
            ) {
                return lattice
            }
        }
        return null
    }

    /**
     * Records a newly sampled lattice for its curve adaptor.
     * @param {object} curve Curve adaptor whose `value` produced the lattice.
     * @param {import('./types.mjs').CurvePolygonLattice} lattice Lattice whose arrays are no longer written by its producer.
     * @returns {void}
     */
    store(curve, lattice) {
        const lattices = this.#byCurve.get(curve)
        if (lattices === undefined) {
            this.#byCurve.set(curve, [lattice])
        } else {
            lattices.push(lattice)
        }
    }
}

/**
 * Applies the SameValue comparison of Object.is to two numbers without passing them to a builtin,
 * so the optimizing compiler can keep both doubles unboxed.
 * @param {number} first First number.
 * @param {number} second Second number.
 * @returns {boolean} Whether both are the same number, distinguishing +0 from -0 and matching NaN with NaN.
 */
function sameValue(first, second) {
    if (first === second) {
        return first !== 0 || 1 / first === 1 / second
    }
    return first !== first && second !== second
}
