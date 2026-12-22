import { bsplineCompactKnotCount } from '../curves/bspline-compact-knot-count.mjs'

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
 * @param {import('./polygon-lattice-cache.mjs').CurvePolygonLatticeCache|null} [lattices=null] Initial lattices of the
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
     * @param {import('./polygon-lattice-cache.mjs').CurvePolygonLatticeCache|null} [lattices=null] Lattices of the owning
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
