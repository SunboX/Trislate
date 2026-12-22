import { PlanarGeometry } from '../../planar/geometry-utils.mjs'

/**
 * Classifies control candidates and range-splitter nodes against the classifier loops of one face.
 *
 * Each loop answers `PlanarGeometry.classifyPointAgainstPolygon2DCode` exactly: zero outside, one strictly
 * inside, two on an edge. The default refinement domain combines those codes as `pointInsidePolygon` and
 * `pointOnPolygonBoundary2D` did for the outer loop and every inner loop. Both predicates scan the same
 * directed edges (previous node to current node, closing edge included) with the same `pointOnSegment2D`
 * test, so "on the boundary" is exactly the code two.
 */
export class DomainLoopClassifier {
    /** @type {PolygonLoopIndex} Index of the outer classifier loop. */
    #outer
    /** @type {PolygonLoopIndex[]} Indices of the inner classifier loops, in the given order. */
    #inner

    /**
     * Indexes the outer loop and the inner loops. The loops are read once here and must not change afterwards.
     * @param {number[][]} outerUvs Ordered outer classifier loop.
     * @param {number[][][]} innerLoops Ordered inner classifier loops.
     */
    constructor(outerUvs, innerLoops) {
        this.#outer = new PolygonLoopIndex(outerUvs)
        this.#inner = innerLoops.map((loop) => new PolygonLoopIndex(loop))
    }

    /**
     * Equals `pointInsidePolygon(uv, outer) && !inner.some((loop) => pointInsidePolygon(uv, loop) || pointOnPolygonBoundary2D(uv, loop))`.
     * @param {number[]} uv Candidate UV.
     * @returns {boolean} Whether the candidate lies inside or on the outer loop and outside every inner loop and its edges.
     */
    containsUv(uv) {
        if (this.#outer.code(uv) === 0) {
            return false
        }
        for (const loop of this.#inner) {
            if (loop.code(uv) !== 0) {
                return false
            }
        }
        return true
    }

    /**
     * Equals `pointInsidePolygon(uv, outer) && !pointOnPolygonBoundary2D(uv, outer)` combined with the same inner-loop
     * condition as `containsUv`: a node on an edge of the outer loop belongs to the frontier, not to the interior.
     * @param {number[]} uv Candidate UV.
     * @returns {boolean} Whether the candidate lies strictly inside the outer loop and outside every inner loop and its edges.
     */
    strictlyContainsUv(uv) {
        if (this.#outer.code(uv) !== 1) {
            return false
        }
        for (const loop of this.#inner) {
            if (loop.code(uv) !== 0) {
                return false
            }
        }
        return true
    }

    /**
     * Equals `pointOnPolygonBoundary2D(uv, outer) || inner.some((loop) => pointOnPolygonBoundary2D(uv, loop))`.
     * @param {number[]} uv Candidate UV.
     * @returns {boolean} Whether the candidate lies on an edge of any loop.
     */
    boundaryContainsUv(uv) {
        if (this.#outer.code(uv) === 2) {
            return true
        }
        for (const loop of this.#inner) {
            if (loop.code(uv) === 2) {
                return true
            }
        }
        return false
    }
}

/**
 * Point-in-polygon classification of one loop with a horizontal slab index over its edges.
 *
 * Edge k runs from node k - 1 (cyclically) to node k, as in `classifyPointAgainstPolygon2DCode`. A query can
 * only touch edge k when `lo <= y <= hi`, where `lo = min(y) - 1e-9` and `hi = max(y) + 1e-9` are the y bounds of
 * `pointOnSegment2D`, computed with the same binary64 operations: the on-edge test checks those bounds, and the
 * crossing test needs one end above `y` and the other at or below it, which implies them. Each edge is listed in
 * every slab from `slab(lo)` to `slab(hi)`. The slab function is monotone (a subtraction, a multiplication by a
 * positive constant, floor and clamping), so `lo <= y <= hi` places the query's slab inside that range. The query
 * then evaluates exactly the original per-edge tests on its slab's edges: the result is two when any edge holds
 * the point, otherwise the parity of the crossings, neither of which depends on the edge order. A loop with a
 * non-finite bound keeps the complete scan.
 */
class PolygonLoopIndex {
    /** @type {number[][]} The loop itself, classified directly when its coordinates cannot be copied exactly. */
    #loop
    /** @type {Float64Array} Per edge: previous U, previous V, current U, current V, lo, hi. */
    #edges
    /** @type {number} Number of edges, equal to the number of loop nodes. */
    #edgeCount
    /** @type {boolean} Whether a coordinate is not a number, so the copy could change comparisons; the loop is then scanned as is. */
    #direct = false
    /** @type {Int32Array|null} Slab start offsets into #slabEdges, null for the complete scan. */
    #slabStarts = null
    /** @type {Int32Array} Edge indices of every slab, slab by slab in ascending edge order. */
    #slabEdges = new Int32Array(0)
    /** @type {number} Number of slabs; one slab lists every edge. */
    #slabCount = 1
    /** @type {number} Smallest edge lower bound, where slab zero starts. */
    #low = 0
    /** @type {number} Largest edge upper bound, where the last slab ends. */
    #high = 0
    /** @type {number} Slabs per unit of V, positive when there is more than one slab. */
    #scale = 0

    /**
     * Copies the loop coordinates and builds the slab index.
     * @param {number[][]} loop Ordered loop nodes; read once.
     */
    constructor(loop) {
        const count = loop.length
        this.#loop = loop
        this.#edgeCount = count
        this.#edges = new Float64Array(count * 6)
        let low = Infinity
        let high = -Infinity
        let finite = true
        for (let index = 0, previousIndex = count - 1; index < count; previousIndex = index, index += 1) {
            const current = loop[index]
            const previous = loop[previousIndex]
            if (!current || typeof current[0] !== 'number' || typeof current[1] !== 'number') {
                // A Float64Array would convert the value, while the original comparisons may not; a missing node
                // must throw where the original scan reaches it.
                this.#direct = true
                return
            }
            const offset = index * 6
            this.#edges[offset] = previous[0]
            this.#edges[offset + 1] = previous[1]
            this.#edges[offset + 2] = current[0]
            this.#edges[offset + 3] = current[1]
            // The y bounds of pointOnSegment2D(point, previous, current), with its operations.
            const lo = Math.min(previous[1], current[1]) - 1e-9
            const hi = Math.max(previous[1], current[1]) + 1e-9
            this.#edges[offset + 4] = lo
            this.#edges[offset + 5] = hi
            if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
                finite = false
            }
            low = Math.min(low, lo)
            high = Math.max(high, hi)
        }
        if (finite && count > 0) {
            this.#buildSlabs(low, high)
        }
    }

    /**
     * Lists every edge in each slab its y bounds overlap.
     * @param {number} low Smallest finite lower bound.
     * @param {number} high Largest finite upper bound.
     * @returns {void}
     */
    #buildSlabs(low, high) {
        const count = this.#edgeCount
        this.#low = low
        this.#high = high
        const span = high - low
        // Each edge occupies about (its extent / span) * slabCount + 1 slabs. Bounding the slab count by four edges
        // per unit of total relative extent keeps the index within about six entries per edge, also for loops
        // whose edges run back and forth across the whole height.
        let extent = 0
        for (let edge = 0; edge < count; edge += 1) {
            extent += (this.#edges[edge * 6 + 5] - this.#edges[edge * 6 + 4]) / span
        }
        // A zero or non-finite span (or a scale that overflows) collapses the index to one slab.
        this.#slabCount =
            span > 0 && Number.isFinite(span) && extent > 0 ? Math.max(1, Math.min(count, 4096, Math.floor((4 * count) / extent))) : 1
        this.#scale = this.#slabCount > 1 ? this.#slabCount / span : 0
        if (!Number.isFinite(this.#scale)) {
            this.#slabCount = 1
            this.#scale = 0
        }
        const starts = new Int32Array(this.#slabCount + 1)
        for (let edge = 0; edge < count; edge += 1) {
            const last = this.#slab(this.#edges[edge * 6 + 5])
            for (let slab = this.#slab(this.#edges[edge * 6 + 4]); slab <= last; slab += 1) {
                starts[slab + 1] += 1
            }
        }
        for (let slab = 0; slab < this.#slabCount; slab += 1) {
            starts[slab + 1] += starts[slab]
        }
        const fill = starts.slice(0, this.#slabCount)
        const slabEdges = new Int32Array(starts[this.#slabCount])
        for (let edge = 0; edge < count; edge += 1) {
            const last = this.#slab(this.#edges[edge * 6 + 5])
            for (let slab = this.#slab(this.#edges[edge * 6 + 4]); slab <= last; slab += 1) {
                slabEdges[fill[slab]++] = edge
            }
        }
        this.#slabStarts = starts
        this.#slabEdges = slabEdges
    }

    /**
     * Maps a y value inside [#low, #high] monotonically to a slab.
     * @param {number} y Finite y value.
     * @returns {number} Slab index in [0, #slabCount).
     */
    #slab(y) {
        if (this.#slabCount === 1) {
            return 0
        }
        const slab = Math.floor((y - this.#low) * this.#scale)
        return slab < 0 ? 0 : slab >= this.#slabCount ? this.#slabCount - 1 : slab
    }

    /**
     * Classifies a point like `PlanarGeometry.classifyPointAgainstPolygon2DCode(point, loop)`.
     * @param {number[]} point Query UV.
     * @returns {0|1|2} Zero outside, one strictly inside, two on an edge.
     */
    code(point) {
        if (this.#direct) {
            return PlanarGeometry.classifyPointAgainstPolygon2DCode(point, this.#loop)
        }
        if (this.#edgeCount === 0) {
            return 0
        }
        const starts = this.#slabStarts
        if (starts === null) {
            return this.#scan(point, null, 0, this.#edgeCount)
        }
        const y = point[1]
        // No edge can hold or cross a point outside every edge's y bounds; a NaN y fails every comparison too.
        if (!(y >= this.#low && y <= this.#high)) {
            return 0
        }
        const slab = this.#slab(y)
        return this.#scan(point, this.#slabEdges, starts[slab], starts[slab + 1])
    }

    /**
     * Evaluates the original on-edge and crossing tests for a run of edges.
     * @param {number[]} point Query UV.
     * @param {Int32Array|null} list Edge indices to visit, or null for edges `from` to `to` in loop order.
     * @param {number} from First position to visit.
     * @param {number} to Position after the last one to visit.
     * @returns {0|1|2} Two when an edge holds the point, otherwise one for an odd number of crossings and zero for an even one.
     */
    #scan(point, list, from, to) {
        const edges = this.#edges
        const x = point[0]
        const y = point[1]
        let inside = false
        for (let position = from; position < to; position += 1) {
            const offset = (list === null ? position : list[position]) * 6
            const previousU = edges[offset]
            const previousV = edges[offset + 1]
            const currentU = edges[offset + 2]
            const currentV = edges[offset + 3]
            // pointOnSegment2D(point, previous, current): signedTriangleArea2D(previous, current, point), then the bounds.
            const area = (currentU - previousU) * (y - previousV) - (currentV - previousV) * (x - previousU)
            if (
                !(Math.abs(area) > 1e-9) &&
                x >= Math.min(previousU, currentU) - 1e-9 &&
                x <= Math.max(previousU, currentU) + 1e-9 &&
                y >= edges[offset + 4] &&
                y <= edges[offset + 5]
            ) {
                return 2
            }
            if (currentV > y !== previousV > y && x <= ((previousU - currentU) * (y - currentV)) / (previousV - currentV) + currentU) {
                inside = !inside
            }
        }
        return inside ? 1 : 0
    }
}
