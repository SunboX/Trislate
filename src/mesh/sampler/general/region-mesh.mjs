import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { PolygonTriangulation } from './polygon-triangulation.mjs'
import { SurfaceChart } from './surface-chart.mjs'

const MAX_NODES = 100_000
const FLIP_TOLERANCE = 1e-12
const MAX_FLIPS_PER_EDGE = 64
const COVER_TOLERANCE = 1e-6
const FLAT_TOLERANCE = 1e-12
const RELATIVE_MINIMUM_SPAN = 2 ** -11
const RELATIVE_CLEARANCE = 0.25
const EDGE_STRIDE = 2 ** 26

/**
 * Meshes one region of the parameter plane.
 *
 * The sides of the wires stay as they are, because neighboring faces use the same nodes. Edges inside the region are flipped until
 * the triangles are as regular as possible and divided until they follow the surface.
 */
export class RegionMesh {
    #chart
    #limits
    #nodes = []
    #points = []
    /**
     * Places of the nodes on the surface. A wire node can lie beside the surface, and no division would make this distance smaller.
     * @type {import('./types.mjs').SurfacePoint[]}
     */
    #surfacePoints = []
    #scale
    #triangles
    #edges = new Map()
    #fixed = new Set()
    /** @type {Map<number, number[]>} Next nodes on the wires. */
    #wireNeighbors = new Map()
    #isSimple
    #span
    /** @type {number[]} Numbers of the triangles that changed since the refinement began. */
    #changed = []

    /**
     * Triangulates the nodes of the wires.
     * @param {import('./types.mjs').TrimmedRegion} region Outer polygon and holes.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @param {import('./types.mjs').RefinementLimits} limits Limits for the interior.
     */
    constructor(region, chart, limits) {
        this.#chart = chart
        this.#limits = limits
        const step = Math.ceil(region.outer.length / 32)
        this.#scale = chart.measureScale(region.outer.filter((node, index) => index % step === 0).map((node) => node.uv))
        const registry = new Map()
        const [outer, ...holes] = [region.outer, ...region.holes].map((wire) => wire.map((node) => this.#register(node, registry)))
        for (const wire of [outer, ...holes]) {
            for (const [index, node] of wire.entries()) {
                const next = wire[(index + 1) % wire.length]
                this.#fixed.add(RegionMesh.#undirectedKey(node, next))
                this.#wireNeighbors.set(node, [...(this.#wireNeighbors.get(node) ?? []), next])
                this.#wireNeighbors.set(next, [...(this.#wireNeighbors.get(next) ?? []), node])
            }
        }
        this.boundaryNodeCount = this.#nodes.length
        this.#triangles = new PolygonTriangulation(this.#points).triangulate(outer, holes)
        this.#isSimple = this.#coversOnce([outer, ...holes])
        for (const [index, triangle] of this.#triangles.entries()) {
            this.#store(index, triangle)
        }
        this.#legalize(this.#triangles.flatMap(([first, second, third]) => [first, second, second, third, third, first]))
    }

    /** @returns {{position: number[], uv: number[], normal: number[]}[]} Nodes of the wires in their order, followed by those inside. */
    get nodes() {
        return this.#nodes
    }

    /** @returns {number[][]} Triangles that run counterclockwise in the parameter plane. */
    get triangles() {
        return this.#triangles
    }

    /**
     * @returns {boolean} Whether the triangles cover the region once. Wires that cross or lie in a hole of others bound no region, and
     *     neither do coarse polygons that collapse to a line.
     */
    get isSimple() {
        return this.#isSimple
    }

    /**
     * Compares the area of all triangles with that between the wires. Triangles with the wrong direction increase the first one only.
     * @param {number[][]} wires Outer polygon and holes.
     * @returns {boolean} Whether both agree.
     */
    #coversOnce(wires) {
        const read = (nodes) => nodes.map((node) => this.#points[node])
        const enclosed = wires.reduce((sum, wire) => sum + PlanarGeometry.signedArea2D(read(wire)), 0)
        const covered = this.#triangles.reduce((sum, triangle) => sum + Math.abs(PlanarGeometry.signedArea2D(read(triangle))), 0)
        const extents = [0, 1].map((axis) => {
            const values = this.#points.map((point) => point[axis])
            return values.reduce((first, second) => Math.max(first, second)) - values.reduce((first, second) => Math.min(first, second))
        })
        this.#span = Math.max(...extents)
        return enclosed > FLAT_TOLERANCE * this.#span ** 2 && Math.abs(covered - enclosed) <= COVER_TOLERANCE * extents[0] * extents[1]
    }

    /**
     * Adds nodes where the triangles leave the surface.
     * @returns {void}
     */
    refine() {
        const settled = new Set()
        // Every division appends the numbers of the triangles that it changes, and this loop reaches them as well.
        this.#changed = [...this.#triangles.keys()]
        for (const index of this.#changed) {
            if (this.#nodes.length >= MAX_NODES) {
                return
            }
            const triangle = this.#triangles[index]
            if (settled.has(triangle)) {
                continue
            }
            const edge = this.#findLongestMissingEdge(triangle, settled)
            const middle = edge ? null : this.#findMissingCenter(triangle)
            if (edge) {
                this.#divideEdge(...edge)
            } else if (middle) {
                this.#divideTriangle(index, middle)
            } else {
                settled.add(triangle)
            }
        }
    }

    /**
     * Finds the longest side of a triangle that needs a node.
     * @param {number[]} triangle Node indexes.
     * @param {Set<number|number[]>} settled Sides and triangles that need no node. Receives the tested sides.
     * @returns {[number, number, import('./types.mjs').SurfacePoint]|null} Ends of the side and its new node, or null.
     */
    #findLongestMissingEdge(triangle, settled) {
        let longest = null
        let greatestSpan = RELATIVE_MINIMUM_SPAN * this.#span
        for (const [corner, first] of triangle.entries()) {
            const second = triangle[(corner + 1) % 3]
            const key = RegionMesh.#undirectedKey(first, second)
            const [start, end] = [this.#points[first], this.#points[second]]
            const span = Math.hypot(end[0] - start[0], end[1] - start[1])
            if (settled.has(key) || this.#fixed.has(key) || span <= greatestSpan) {
                continue
            }
            const [from, to] = [first, second].map((node) => this.#surfacePoints[node])
            const clearance = this.#measureClearance(first, second)
            // The sides of the wires stay as they are. An edge that leaves one of them at a small angle would be halved again and again
            // when the normals turn along the wire, so it only has to follow the surface.
            const isBeside = clearance < RELATIVE_CLEARANCE * SurfaceChart.distance(from.position, to.position)
            const limits = isBeside ? { ...this.#limits, angle: Math.PI } : this.#limits
            const middle = clearance > this.#limits.deflection ? this.#chart.findMissingNode(from, to, limits) : null
            if (middle) {
                longest = [first, second, middle]
                greatestSpan = span
            } else {
                settled.add(key)
            }
        }
        return longest
    }

    /**
     * Measures how close the middle of an edge is to the sides of the wires that meet at its ends.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @returns {number} Smallest distance, or infinity when no end lies on a wire.
     */
    #measureClearance(first, second) {
        const [from, to] = [first, second].map((node) => this.#surfacePoints[node].position)
        const middle = from.map((value, axis) => 0.5 * (value + to[axis]))
        return Math.min(
            Infinity,
            ...[first, second].flatMap((node) =>
                (this.#wireNeighbors.get(node) ?? []).map((neighbor) =>
                    SurfaceChart.distanceToSegment(middle, this.#surfacePoints[node].position, this.#surfacePoints[neighbor].position)
                )
            )
        )
    }

    /**
     * Adds a node, or returns the node of another wire at the same place.
     * @param {import('./types.mjs').ChartNode} node Node of a wire or of the interior.
     * @param {Map<string, number>|null} [registry=null] Wire nodes by their parameters.
     * @returns {number} Node index.
     */
    #register(node, registry = null) {
        const point = node.uv.map((value, axis) => value * this.#scale[axis])
        const key = point.join()
        const known = registry?.get(key)
        if (known !== undefined) {
            return known
        }
        const surfacePoint = this.#chart.locate(node.uv)
        const index = this.#nodes.length
        this.#nodes.push({ ...node, normal: surfacePoint.normal })
        this.#points.push(point)
        this.#surfacePoints.push(surfacePoint)
        registry?.set(key, index)
        return index
    }

    /**
     * Tests a triangle against the surface at its center.
     * @param {number[]} triangle Node indexes.
     * @returns {import('./types.mjs').SurfacePoint|null} Surface point at the center when it is needed, otherwise null.
     */
    #findMissingCenter(triangle) {
        const corners = triangle.map((node) => this.#surfacePoints[node])
        const heights = corners.map(({ position }, index) =>
            SurfaceChart.distanceToSegment(position, corners[(index + 1) % 3].position, corners[(index + 2) % 3].position)
        )
        // Beside a coarse side of a wire, only the height of the triangle becomes smaller with every division.
        if (Math.min(...heights) <= this.#limits.deflection) {
            return null
        }
        const average = (key, axis) => corners.reduce((sum, corner) => sum + corner[key][axis], 0) / 3
        const center = this.#chart.locate([0, 1].map((axis) => average('uv', axis)))
        const distance = center.position.reduce((sum, value, axis) => sum + (value - average('position', axis)) * center.normal[axis], 0)
        return Math.abs(distance) > this.#limits.deflection ? center : null
    }

    /**
     * Divides an edge and both triangles beside it.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @param {import('./types.mjs').ChartNode} node New node on the edge.
     * @returns {void}
     */
    #divideEdge(first, second, node) {
        const left = this.#edges.get(first * EDGE_STRIDE + second)
        const right = this.#edges.get(second * EDGE_STRIDE + first)
        if (left === undefined || right === undefined) {
            return
        }
        const [leftApex, rightApex] = [this.#apex(left, first, second), this.#apex(right, first, second)]
        const middle = this.#register(node)
        this.#remove(left)
        this.#remove(right)
        this.#store(left, [first, middle, leftApex])
        this.#store(right, [middle, first, rightApex])
        this.#store(this.#triangles.length, [middle, second, leftApex])
        this.#store(this.#triangles.length, [second, middle, rightApex])
        this.#legalize([second, leftApex, leftApex, first, first, rightApex, rightApex, second])
    }

    /**
     * Divides a triangle at a node inside it.
     * @param {number} index Triangle index.
     * @param {import('./types.mjs').ChartNode} node New node.
     * @returns {void}
     */
    #divideTriangle(index, node) {
        const [first, second, third] = this.#triangles[index]
        const middle = this.#register(node)
        this.#remove(index)
        this.#store(index, [first, second, middle])
        this.#store(this.#triangles.length, [second, third, middle])
        this.#store(this.#triangles.length, [third, first, middle])
        this.#legalize([first, second, second, third, third, first])
    }

    /**
     * Flips edges until no node lies in the circle around a neighboring triangle.
     * @param {number[]} ends Start and end of every edge to test, one after another.
     * @returns {void}
     */
    #legalize(ends) {
        const pending = ends.slice()
        // Rounding can let two flips undo each other. The Delaunay algorithm itself needs far fewer steps.
        for (let budget = MAX_FLIPS_PER_EDGE * pending.length; pending.length > 0 && budget > 0; budget -= 1) {
            const second = pending.pop()
            const first = pending.pop()
            const left = this.#edges.get(first * EDGE_STRIDE + second)
            const right = this.#edges.get(second * EDGE_STRIDE + first)
            if (left === undefined || right === undefined || this.#fixed.has(RegionMesh.#undirectedKey(first, second))) {
                continue
            }
            const [leftApex, rightApex] = [this.#apex(left, first, second), this.#apex(right, first, second)]
            if (
                leftApex === rightApex ||
                this.#edges.has(leftApex * EDGE_STRIDE + rightApex) ||
                this.#edges.has(rightApex * EDGE_STRIDE + leftApex)
            ) {
                continue
            }
            if (this.#shouldFlip(first, second, leftApex, rightApex)) {
                this.#remove(left)
                this.#remove(right)
                this.#store(left, [first, rightApex, leftApex])
                this.#store(right, [rightApex, second, leftApex])
                pending.push(first, rightApex, rightApex, second, second, leftApex, leftApex, first)
            }
        }
    }

    /**
     * Compares both diagonals of the quadrilateral around an edge.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @param {number} left Opposite node on the left.
     * @param {number} right Opposite node on the right.
     * @returns {boolean} Whether the other diagonal gives more regular triangles.
     */
    #shouldFlip(first, second, left, right) {
        const [a, b, c, d] = [first, second, left, right].map((index) => this.#points[index])
        const [ca, cb, da, db] = [
            [a, c],
            [b, c],
            [a, d],
            [b, d]
        ].map(([end, start]) => [end[0] - start[0], end[1] - start[1]])
        const [sineLeft, cosineLeft] = [ca[0] * cb[1] - ca[1] * cb[0], ca[0] * cb[0] + ca[1] * cb[1]]
        const [sineRight, cosineRight] = [db[0] * da[1] - db[1] * da[0], da[0] * db[0] + da[1] * db[1]]
        const size = Math.hypot(...ca) * Math.hypot(...cb) * Math.hypot(...da) * Math.hypot(...db)
        // The angles opposite to an edge of a Delaunay mesh add up to at most 180 degrees.
        if (sineLeft * cosineRight + cosineLeft * sineRight >= -FLIP_TOLERANCE * size) {
            return false
        }
        // Both new triangles must have an area. Otherwise the quadrilateral has a corner on or behind the new diagonal.
        const diagonal = [c[0] - d[0], c[1] - d[1]]
        const atFirst = diagonal[0] * (a[1] - d[1]) - diagonal[1] * (a[0] - d[0])
        const atSecond = diagonal[0] * (b[1] - d[1]) - diagonal[1] * (b[0] - d[0])
        return atFirst > 0 && atSecond < 0
    }

    /**
     * Returns the corner of a triangle opposite to an edge.
     * @param {number} index Triangle index.
     * @param {number} first One end of the edge.
     * @param {number} second Other end of the edge.
     * @returns {number} Node index.
     */
    #apex(index, first, second) {
        return this.#triangles[index].find((node) => node !== first && node !== second)
    }

    /**
     * Stores a triangle and its directed edges.
     * @param {number} index Triangle index.
     * @param {number[]} triangle Counterclockwise node indexes.
     * @returns {void}
     */
    #store(index, triangle) {
        this.#triangles[index] = triangle
        this.#changed.push(index)
        for (let side = 0; side < 3; side += 1) {
            this.#edges.set(triangle[side] * EDGE_STRIDE + triangle[(side + 1) % 3], index)
        }
    }

    /**
     * Removes the directed edges of a triangle that is about to change.
     * @param {number} index Triangle index.
     * @returns {void}
     */
    #remove(index) {
        const triangle = this.#triangles[index]
        for (let side = 0; side < 3; side += 1) {
            this.#edges.delete(triangle[side] * EDGE_STRIDE + triangle[(side + 1) % 3])
        }
    }

    /**
     * Returns the same number for both directions of an edge.
     * @param {number} first Node index.
     * @param {number} second Node index.
     * @returns {number} Edge key.
     */
    static #undirectedKey(first, second) {
        return Math.min(first, second) * EDGE_STRIDE + Math.max(first, second)
    }
}
