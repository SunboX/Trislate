import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { BoundaryCheck, ParameterLoops } from './boundary-check.mjs'
import { NodePairs, PolygonTriangulation } from './polygon-triangulation.mjs'
import { SurfaceChart } from './surface-chart.mjs'
import { TrimmedRegions } from './trimmed-regions.mjs'

const DEFAULT_ANGULAR_DEFLECTION = 0.35
const RELATIVE_MINIMUM_SIZE = 0.1
const RELATIVE_POINT_TOLERANCE = 1e-3
const RELATIVE_AREA_TOLERANCE = 0.01
const RELATIVE_GAP_TOLERANCE = 0.5
const MAX_INNER_NODES = 1_000_000
const FLIP_TOLERANCE = 1e-12
const FOLD_TOLERANCE = 1e-9
const MAX_FLIPS_PER_EDGE = 64
const COVER_TOLERANCE = 1e-6
const FLAT_TOLERANCE = 1e-12
const RELATIVE_MINIMUM_SPAN = 2 ** -11
// Triangles of a regular face are never this flat. The nodes beside a wrong side of a wire reach the limit after 20 divisions.
const RELATIVE_FLATNESS = 2 ** -20
const RELATIVE_CLEARANCE = 0.25
// States of an edge that is not divided.
const WIRE_SIDE = 1
const SETTLED = 2

/**
 * Meshes a face with any combination of wires on any surface.
 *
 * The other samplers follow the reference step by step for one kind of face each. This one needs only closed wires, the parameters of
 * their nodes and a surface that can be evaluated. It handles faces for which no other sampler exists.
 */
export class GeneralFaceMesher {
    /**
     * Replaces a mesh that does not cover its face.
     * @param {object} face Face topology.
     * @param {object|null} surface Support surface.
     * @param {{faceChordTolerance: number, angularDeflection?: number}} settings Meshing settings of the face in document units.
     * @param {{positions: number[][], normals: number[][], indices: ArrayLike<number>, isUnrefined?: boolean}} sample Mesh of another
     *     sampler, which can be empty. One without refinement only serves when there is no better one.
     * @returns {{positions: number[][], normals: number[][], indices: ArrayLike<number>}} The given mesh when it covers the face or
     *     when there is no better one, otherwise a new mesh.
     */
    static complete(face, surface, settings, sample) {
        if (!surface) {
            return sample
        }
        const check = new BoundaryCheck(face, surface, settings)
        const result = sample.indices.length > 0 ? check.compare(sample) : null
        if (result?.endsAtWires && !result.hasReversedWire && !sample.isUnrefined) {
            // The wires confirm the direction. The normals of the other samplers do not know about a reversed trim.
            return AnalyticGeometry.isMirrored(surface) ? { ...sample, preserveWinding: true } : sample
        }
        const generalSample = GeneralFaceMesher.sample(face, surface, settings)
        const generalResult = generalSample.indices.length > 0 ? check.compare(generalSample) : null
        if (!generalResult?.endsAtWires) {
            return sample
        }
        // A wire can run against both meshes. Then the file states the wrong direction, and the first mesh is right.
        const isFilled = result?.endsAtWires && generalResult.gap < RELATIVE_GAP_TOLERANCE * result.gap
        const [area, generalArea] = [sample, generalSample].map((mesh) => BoundaryCheck.measureArea(mesh))
        const isOtherArea = Math.abs(area - generalArea) > RELATIVE_AREA_TOLERANCE * generalArea
        return !result?.endsAtWires || sample.isUnrefined || (isFilled && isOtherArea) ? generalSample : sample
    }

    /**
     * Meshes a face between the shared polygons of its edges.
     * @param {object} face Face topology.
     * @param {object|null} surface Support surface.
     * @param {{faceChordTolerance: number, angularDeflection?: number}} settings Meshing settings of the face in document units.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Mesh of the face, without triangles when its wires do
     *     not bound exactly one region.
     */
    static sample(face, surface, settings) {
        // A revolved line can run against the axis. Then the face looks the other way than the cone or cylinder of the same shape.
        const source = surface?.sourceSurfaceOfRevolution ?? surface
        return GeneralFaceMesher.#mesh(source, face.sameSense !== false, settings, (chart, limits) => {
            const loops = ParameterLoops.resolve(face, surface, chart, settings)
            return loops && new TrimmedRegions(chart, limits).assemble(loops)
        })
    }

    /**
     * Meshes a surface between constant parameters. No edge limits such a face.
     * @param {{surface: object, domains: number[][]}} rectangle Surface with its first and last parameter in U and V.
     * @param {boolean} sameSense Whether the face has the direction of its surface.
     * @param {{faceChordTolerance: number, angularDeflection?: number}} settings Meshing settings of the face in document units.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Mesh of the rectangle.
     */
    static fill({ surface, domains }, sameSense, settings) {
        return GeneralFaceMesher.#mesh(surface, sameSense, settings, (chart, limits) => new TrimmedRegions(chart, limits).enclose(domains))
    }

    /**
     * Meshes one region of a surface.
     * @param {object|null} surface Surface whose parameters the region has.
     * @param {boolean} sameSense Whether the face has the direction of its surface.
     * @param {{faceChordTolerance: number, angularDeflection?: number}} settings Meshing settings of the face in document units.
     * @param {(chart: SurfaceChart, limits: import('./types.mjs').RefinementLimits) => import('./types.mjs').TrimmedRegion|null} assemble
     *     Finds the region in the parameter plane.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Mesh, without triangles when there is no simply bounded
     *     region.
     */
    static #mesh(surface, sameSense, settings, assemble) {
        const deflection = settings.faceChordTolerance
        if (!surface || !(deflection > 0)) {
            return PlanarGeometry.createEmptySample()
        }
        const limits = {
            deflection,
            drift: Infinity,
            angle: settings.angularDeflection > 0 ? settings.angularDeflection : DEFAULT_ANGULAR_DEFLECTION,
            minimumSize: RELATIVE_MINIMUM_SIZE * deflection
        }
        const chart = new SurfaceChart(surface, RELATIVE_POINT_TOLERANCE * deflection)
        const region = assemble(chart, limits)
        if (!region) {
            return PlanarGeometry.createEmptySample()
        }
        const mesh = new RegionMesh(region, chart, limits)
        if (!mesh.isSimple) {
            return PlanarGeometry.createEmptySample()
        }
        mesh.refine()
        mesh.unfold()
        return GeneralFaceMesher.#buildSample(mesh, sameSense)
    }

    /**
     * Converts a mesh of the parameter plane.
     * @param {RegionMesh} mesh Refined mesh.
     * @param {boolean} sameSense Whether the face has the direction of its surface.
     * @returns {{
     *     positions: number[][], normals: number[][], indices: number[], preserveVertices: boolean, preserveWinding: boolean,
     *     retainedBoundaryVertexCount: number
     * }} Sample with the used nodes only.
     */
    static #buildSample(mesh, sameSense) {
        const { nodes } = mesh
        // The triangles at a pole have two corners at the same point.
        const corners = mesh.indices.filter((node, corner, indices) => {
            const start = corner - (corner % 3)
            const [first, second, third] = [nodes[indices[start]], nodes[indices[start + 1]], nodes[indices[start + 2]]]
            return first.position !== second.position && second.position !== third.position && third.position !== first.position
        })
        const vertexByNode = new Int32Array(nodes.length).fill(-1)
        for (const node of corners) {
            vertexByNode[node] = 0
        }
        const used = []
        for (let node = 0; node < nodes.length; node += 1) {
            if (vertexByNode[node] === 0) {
                vertexByNode[node] = used.length
                used.push(node)
            }
        }
        if (!sameSense) {
            // The other direction exchanges the last two corners.
            for (let corner = 1; corner < corners.length; corner += 3) {
                const second = corners[corner]
                corners[corner] = corners[corner + 1]
                corners[corner + 1] = second
            }
        }
        return {
            positions: used.map((node) => nodes[node].position),
            normals: used.map((node) => (sameSense ? nodes[node].normal : nodes[node].normal.map((value) => -value))),
            indices: corners.map((node) => vertexByNode[node]),
            preserveVertices: true,
            // The parameter plane gives every triangle its direction. A sliver beside a pole would give it by chance.
            preserveWinding: true,
            retainedBoundaryVertexCount: used.filter((node) => node < mesh.boundaryNodeCount).length
        }
    }
}

/**
 * Meshes one region of the parameter plane.
 *
 * The sides of the wires stay as they are, because neighboring faces use the same nodes. Edges inside the region are flipped until
 * the triangles are as regular as possible and divided until they follow the surface.
 */
export class RegionMesh {
    #chart
    #limits
    /** @type {import('./types.mjs').RefinementLimits} Limits for an edge that leaves the side of a wire at a small angle. */
    #limitsBesideWires
    #nodes = []
    #points = []
    /**
     * Places of the nodes on the surface. A wire node can lie beside the surface, and no division would make this distance smaller.
     * @type {import('./types.mjs').SurfacePoint[]}
     */
    #surfacePoints = []
    #scale
    /** @type {number[]} Three nodes of every triangle, one triangle after another. */
    #corners = []
    /** Triangle on the left of every directed edge. */
    #edges
    /** State of the edges that are not divided, with the smaller node first. */
    #states
    /** @type {boolean[]} Whether a triangle needs no further node. */
    #isSettled = []
    /** @type {number[][]} Next nodes on the wires for every node of a wire. */
    #wireNeighbors = []
    #isSimple
    #span
    /** @type {number[]} Numbers of the triangles that changed since the refinement began. */
    #changed = []

    /**
     * Triangulates the nodes of the wires.
     * @param {import('./types.mjs').TrimmedRegion} region Outer polygon and holes.
     * @param {SurfaceChart} chart Parameter plane of the surface.
     * @param {import('./types.mjs').RefinementLimits} limits Limits for the interior.
     */
    constructor(region, chart, limits) {
        this.#chart = chart
        this.#limits = limits
        this.#limitsBesideWires = { ...limits, angle: Math.PI }
        // A line around a pole has no length. It would let the whole face seem narrow and its triangles become much too short.
        const places = region.outer.filter((node) => !node.pole)
        const step = Math.ceil(places.length / 32)
        this.#scale = chart.measureScale(places.filter((node, index) => index % step === 0).map((node) => node.uv))
        const registry = new Map()
        const [outer, ...holes] = [region.outer, ...region.holes].map((wire) => wire.map((node) => this.#registerWireNode(node, registry)))
        this.boundaryNodeCount = this.#nodes.length
        this.#edges = new NodePairs(6 * this.boundaryNodeCount)
        this.#states = new NodePairs(3 * this.boundaryNodeCount)
        this.#wireNeighbors = this.#nodes.map(() => [])
        for (const wire of [outer, ...holes]) {
            for (const [index, node] of wire.entries()) {
                const next = wire[(index + 1) % wire.length]
                this.#states.set(Math.min(node, next), Math.max(node, next), WIRE_SIDE)
                this.#wireNeighbors[node].push(next)
                this.#wireNeighbors[next].push(node)
            }
        }
        const triangles = new PolygonTriangulation(this.#points).triangulate(outer, holes)
        this.#isSimple = this.#coversOnce([outer, ...holes], triangles)
        for (const [index, [first, second, third]] of triangles.entries()) {
            this.#store(index, first, second, third)
        }
        this.#legalize(triangles.flatMap(([first, second, third]) => [first, second, second, third, third, first]))
    }

    /** @returns {{position: number[], uv: number[], normal: number[]}[]} Nodes of the wires in their order, followed by those inside. */
    get nodes() {
        return this.#nodes
    }

    /** @returns {number[]} Nodes of the triangles, which run counterclockwise in the parameter plane. */
    get indices() {
        return this.#corners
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
     * @param {number[][]} triangles Nodes of the triangles.
     * @returns {boolean} Whether both agree.
     */
    #coversOnce(wires, triangles) {
        /**
         * Measures a polygon.
         * @param {number[]} nodes Node indexes of its corners.
         * @returns {number} Signed area in the scaled parameter plane.
         */
        const measure = (nodes) => PlanarGeometry.signedArea2D(nodes.map((node) => this.#points[node]))
        const enclosed = wires.reduce((sum, wire) => sum + measure(wire), 0)
        const covered = triangles.reduce((sum, triangle) => sum + Math.abs(measure(triangle)), 0)
        const extents = [0, 1].map((axis) => {
            const values = this.#points.map((point) => point[axis])
            return values.reduce((first, second) => Math.max(first, second)) - values.reduce((first, second) => Math.min(first, second))
        })
        // A region can wind around the surface many times. Its triangles are still not larger than the surface.
        this.#span = Math.max(
            ...extents.map((extent, axis) => Math.min(extent, (this.#chart.periods[axis] ?? Infinity) * this.#scale[axis]))
        )
        return enclosed > FLAT_TOLERANCE * this.#span ** 2 && Math.abs(covered - enclosed) <= COVER_TOLERANCE * extents[0] * extents[1]
    }

    /**
     * Adds nodes where the triangles leave the surface.
     * @returns {void}
     */
    refine() {
        // Every division appends the numbers of the triangles that it changes, and this loop reaches them as well.
        this.#changed = Array.from({ length: this.#corners.length / 3 }, (unused, index) => index)
        for (const index of this.#changed) {
            // Every division makes edges or triangles smaller until they are fine enough. The limit only protects the memory.
            if (this.#nodes.length >= this.boundaryNodeCount + MAX_INNER_NODES) {
                return
            }
            if (this.#isSettled[index]) {
                continue
            }
            // Three nodes on a line of the parameter plane have no place for another one between them. They lie along a side of a wire that
            // is not on the surface, because its end got the parameters of another place. Their edges could be divided forever.
            const height = this.#measureHeight(index)
            const edge = height > RELATIVE_FLATNESS ? this.#findLongestMissingEdge(index) : null
            const middle = edge || height <= RELATIVE_MINIMUM_SPAN ? null : this.#findMissingCenter(index)
            if (edge) {
                this.#divideEdge(...edge)
            } else if (middle) {
                this.#divideTriangle(index, middle)
            } else {
                this.#isSettled[index] = true
            }
        }
    }

    /**
     * Turns folded triangles to the side of the surface.
     *
     * The parameter plane is distorted, most of all around a pole, where a whole line of it is a single point. A node beside the longest
     * side of a flat triangle can then lie on its other side on the surface. Such a side is replaced by the other diagonal of the
     * quadrilateral around it.
     * @returns {void}
     */
    unfold() {
        const pending = Array.from({ length: this.#corners.length / 3 }, (unused, index) => index)
        const mostSteps = MAX_FLIPS_PER_EDGE * pending.length
        for (const index of pending) {
            const corners = this.#corners.slice(3 * index, 3 * index + 3)
            if (this.#measureFold(...corners) === 0 || pending.length > mostSteps) {
                continue
            }
            const lengths = corners.map((node, corner) => this.#measureLength(node, corners[(corner + 1) % 3]))
            const longest = lengths.indexOf(Math.max(...lengths))
            const [first, second, leftApex] = [0, 1, 2].map((step) => corners[(longest + step) % 3])
            const right = this.#edges.get(second, first)
            if (right < 0 || this.#isWireSide(first, second) || !this.#isConvex(first, second, index, right)) {
                continue
            }
            const rightApex = this.#apex(right, first, second)
            const before = this.#measureFold(first, second, leftApex) + this.#measureFold(second, first, rightApex)
            const after = this.#measureFold(first, rightApex, leftApex) + this.#measureFold(rightApex, second, leftApex)
            // Several nodes in a row can be in the wrong order around a pole. Each step separates one of them from the pole, even if the
            // next triangle is larger for the moment.
            if (this.#nodes[first].pole || this.#nodes[second].pole || after < before * (1 - FOLD_TOLERANCE)) {
                this.#flip(first, second, index, right)
                pending.push(index, right)
            }
        }
    }

    /**
     * Measures how far a triangle looks to the wrong side of the surface.
     * @param {number} first First node, in counterclockwise order in the parameter plane.
     * @param {number} second Second node.
     * @param {number} third Third node.
     * @returns {number} Its area as seen from outside, or zero when it looks to the right side.
     */
    #measureFold(first, second, third) {
        const nodes = [this.#nodes[first], this.#nodes[second], this.#nodes[third]]
        const [origin, side, other] = nodes.map(({ position }) => position)
        const [ux, uy, uz] = [side[0] - origin[0], side[1] - origin[1], side[2] - origin[2]]
        const [vx, vy, vz] = [other[0] - origin[0], other[1] - origin[1], other[2] - origin[2]]
        const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
        const outward = nodes.reduce((sum, { normal }) => sum + x * normal[0] + y * normal[1] + z * normal[2], 0) / 6
        const extent = ux * ux + uy * uy + uz * uz + vx * vx + vy * vy + vz * vz
        return outward < -FOLD_TOLERANCE * extent ? -outward : 0
    }

    /**
     * Measures the distance between two nodes.
     * @param {number} first Node index.
     * @param {number} second Node index.
     * @returns {number} Distance in document units.
     */
    #measureLength(first, second) {
        return SurfaceChart.distance(this.#nodes[first].position, this.#nodes[second].position)
    }

    /**
     * Finds the longest side of a triangle that needs a node. The other sides count as settled.
     * @param {number} index Triangle index.
     * @returns {[number, number, import('./types.mjs').SurfacePoint]|null} Ends of the side and its new node, or null.
     */
    #findLongestMissingEdge(index) {
        let longest = null
        let greatestSpan = RELATIVE_MINIMUM_SPAN * this.#span
        for (let side = 0; side < 3; side += 1) {
            const first = this.#corners[3 * index + side]
            const second = this.#corners[3 * index + ((side + 1) % 3)]
            const start = this.#points[first]
            const end = this.#points[second]
            const span = Math.hypot(end[0] - start[0], end[1] - start[1])
            if (span <= greatestSpan || this.#states.get(Math.min(first, second), Math.max(first, second)) >= 0) {
                continue
            }
            const middle = this.#findMissingMiddle(first, second)
            if (middle) {
                longest = [first, second, middle]
                greatestSpan = span
            } else {
                this.#states.set(Math.min(first, second), Math.max(first, second), SETTLED)
            }
        }
        return longest
    }

    /**
     * Tests an edge against the surface.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @returns {import('./types.mjs').SurfacePoint|null} Surface point in the middle of the edge when it is needed, otherwise null.
     */
    #findMissingMiddle(first, second) {
        const from = this.#surfacePoints[first]
        const to = this.#surfacePoints[second]
        const clearance = this.#measureClearance(first, second)
        // The way around a closed surface can start and end at the same seam. The chord lies beside this wire then, but not the surface.
        const leadsAround = this.#chart.periods.some((period, axis) => period && Math.abs(to.uv[axis] - from.uv[axis]) >= 0.5 * period)
        if (!(clearance > this.#limits.deflection) && !leadsAround) {
            return null
        }
        // The sides of the wires stay as they are. An edge that leaves one of them at a small angle would be halved again and again
        // when the normals turn along the wire, so it only has to follow the surface.
        const isBeside = clearance < RELATIVE_CLEARANCE * SurfaceChart.distance(from.position, to.position)
        return this.#chart.findMissingNode(from, to, isBeside ? this.#limitsBesideWires : this.#limits)
    }

    /**
     * Measures how close the middle of an edge is to the sides of the wires that meet at its ends.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @returns {number} Smallest distance, or infinity when no end lies on a wire.
     */
    #measureClearance(first, second) {
        if (Math.min(first, second) >= this.boundaryNodeCount) {
            return Infinity
        }
        const start = this.#surfacePoints[first].position
        const end = this.#surfacePoints[second].position
        const middle = [0.5 * (start[0] + end[0]), 0.5 * (start[1] + end[1]), 0.5 * (start[2] + end[2])]
        let clearance = Infinity
        for (const node of [first, second]) {
            for (const neighbor of this.#wireNeighbors[node] ?? []) {
                const { position } = this.#surfacePoints[node]
                clearance = Math.min(clearance, SurfaceChart.distanceToSegment(middle, position, this.#surfacePoints[neighbor].position))
            }
        }
        return clearance
    }

    /**
     * Adds a node of a wire, or returns the node of another wire at the same place.
     * @param {import('./types.mjs').ChartNode} node Node of a wire, which can lie beside the surface.
     * @param {Map<string, number>} registry Wire nodes by their parameters.
     * @returns {number} Node index.
     */
    #registerWireNode(node, registry) {
        const key = `${node.uv[0] * this.#scale[0]},${node.uv[1] * this.#scale[1]}`
        const known = registry.get(key)
        if (known !== undefined) {
            return known
        }
        const index = this.#addNode(node, this.#chart.locate(node.uv))
        registry.set(key, index)
        return index
    }

    /**
     * Adds a node.
     * @param {import('./types.mjs').ChartNode} node Node of a wire or of the interior.
     * @param {import('./types.mjs').SurfacePoint} surfacePoint Its place on the surface.
     * @returns {number} Node index.
     */
    #addNode(node, surfacePoint) {
        this.#nodes.push({ ...node, normal: surfacePoint.normal })
        this.#points.push([node.uv[0] * this.#scale[0], node.uv[1] * this.#scale[1]])
        return this.#surfacePoints.push(surfacePoint) - 1
    }

    /**
     * Measures how far the nodes of a triangle are from a common line of the parameter plane.
     * @param {number} index Triangle index.
     * @returns {number} Height above the longest side in proportion to the span of the face.
     */
    #measureHeight(index) {
        const start = this.#points[this.#corners[3 * index]]
        const side = this.#points[this.#corners[3 * index + 1]]
        const apex = this.#points[this.#corners[3 * index + 2]]
        const longest = Math.max(
            Math.hypot(side[0] - start[0], side[1] - start[1]),
            Math.hypot(apex[0] - side[0], apex[1] - side[1]),
            Math.hypot(start[0] - apex[0], start[1] - apex[1])
        )
        const doubleArea = (side[0] - start[0]) * (apex[1] - start[1]) - (side[1] - start[1]) * (apex[0] - start[0])
        return longest > 0 ? doubleArea / (this.#span * longest) : 0
    }

    /**
     * Tests a triangle against the surface at its center.
     * @param {number} index Triangle index.
     * @returns {import('./types.mjs').SurfacePoint|null} Surface point at the center when it is needed, otherwise null.
     */
    #findMissingCenter(index) {
        const [first, second, third] = [0, 1, 2].map((corner) => this.#surfacePoints[this.#corners[3 * index + corner]])
        // Beside a coarse side of a wire, only the height of the triangle becomes smaller with every division. It is measured along the
        // surface, because the side stays below or above it.
        const height = Math.min(
            SurfaceChart.distanceAlongSurface(first, second.position, third.position),
            SurfaceChart.distanceAlongSurface(second, third.position, first.position),
            SurfaceChart.distanceAlongSurface(third, first.position, second.position)
        )
        if (height <= this.#limits.deflection) {
            return null
        }
        const center = this.#chart.locate([(first.uv[0] + second.uv[0] + third.uv[0]) / 3, (first.uv[1] + second.uv[1] + third.uv[1]) / 3])
        let distance = 0
        for (let axis = 0; axis < 3; axis += 1) {
            const average = (first.position[axis] + second.position[axis] + third.position[axis]) / 3
            distance += (center.position[axis] - average) * center.normal[axis]
        }
        return Math.abs(distance) > this.#limits.deflection ? center : null
    }

    /**
     * Divides an edge and both triangles beside it.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @param {import('./types.mjs').SurfacePoint} point Place of the new node on the edge.
     * @returns {void}
     */
    #divideEdge(first, second, point) {
        const left = this.#edges.get(first, second)
        const right = this.#edges.get(second, first)
        if (left < 0 || right < 0) {
            return
        }
        const leftApex = this.#apex(left, first, second)
        const rightApex = this.#apex(right, first, second)
        const middle = this.#addNode(point, point)
        this.#edges.delete(first, second)
        this.#edges.delete(second, first)
        this.#store(left, first, middle, leftApex)
        this.#store(right, middle, first, rightApex)
        this.#store(this.#corners.length / 3, middle, second, leftApex)
        this.#store(this.#corners.length / 3, second, middle, rightApex)
        this.#legalize([second, leftApex, leftApex, first, first, rightApex, rightApex, second])
    }

    /**
     * Divides a triangle at a node inside it.
     * @param {number} index Triangle index.
     * @param {import('./types.mjs').SurfacePoint} point Place of the new node.
     * @returns {void}
     */
    #divideTriangle(index, point) {
        const [first, second, third] = this.#corners.slice(3 * index, 3 * index + 3)
        const middle = this.#addNode(point, point)
        this.#store(index, first, second, middle)
        this.#store(this.#corners.length / 3, second, third, middle)
        this.#store(this.#corners.length / 3, third, first, middle)
        this.#legalize([first, second, second, third, third, first])
    }

    /**
     * Flips edges until no node lies in the circle around a neighboring triangle.
     * @param {number[]} pending Start and end of every edge to test, one after another. The list is used up.
     * @returns {void}
     */
    #legalize(pending) {
        // Rounding can let two flips undo each other. The Delaunay algorithm itself needs far fewer steps.
        for (let budget = MAX_FLIPS_PER_EDGE * pending.length; pending.length > 0 && budget > 0; budget -= 1) {
            const second = pending.pop()
            const first = pending.pop()
            const left = this.#edges.get(first, second)
            const right = this.#edges.get(second, first)
            if (left < 0 || right < 0 || this.#isWireSide(first, second)) {
                continue
            }
            const leftApex = this.#apex(left, first, second)
            const rightApex = this.#apex(right, first, second)
            if (this.#shouldFlip(first, second, leftApex, rightApex) && this.#isConvex(first, second, left, right)) {
                this.#flip(first, second, left, right)
                pending.push(first, rightApex, rightApex, second, second, leftApex, leftApex, first)
            }
        }
    }

    /**
     * Tests whether an edge can be replaced by the other diagonal of the quadrilateral around it.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @param {number} left Triangle on its left.
     * @param {number} right Triangle on its right.
     * @returns {boolean} Whether both new triangles have an area. Otherwise the quadrilateral has a corner on or behind the new diagonal.
     */
    #isConvex(first, second, left, right) {
        const leftApex = this.#apex(left, first, second)
        const rightApex = this.#apex(right, first, second)
        if (leftApex === rightApex || this.#edges.get(leftApex, rightApex) >= 0 || this.#edges.get(rightApex, leftApex) >= 0) {
            return false
        }
        const [ax, ay] = this.#points[first]
        const [bx, by] = this.#points[second]
        const [cx, cy] = this.#points[leftApex]
        const [dx, dy] = this.#points[rightApex]
        const atFirst = (cx - dx) * (ay - dy) - (cy - dy) * (ax - dx)
        const atSecond = (cx - dx) * (by - dy) - (cy - dy) * (bx - dx)
        return atFirst > 0 && atSecond < 0
    }

    /**
     * Replaces an edge by the other diagonal of the quadrilateral around it.
     * @param {number} first Start of the edge.
     * @param {number} second End of the edge.
     * @param {number} left Triangle on its left.
     * @param {number} right Triangle on its right.
     * @returns {void}
     */
    #flip(first, second, left, right) {
        const leftApex = this.#apex(left, first, second)
        const rightApex = this.#apex(right, first, second)
        this.#edges.delete(first, second)
        this.#edges.delete(second, first)
        this.#store(left, first, rightApex, leftApex)
        this.#store(right, rightApex, second, leftApex)
    }

    /**
     * Tests whether an edge belongs to a wire.
     * @param {number} first One end of the edge.
     * @param {number} second Other end of the edge.
     * @returns {boolean} Whether the edge has to stay as it is.
     */
    #isWireSide(first, second) {
        return (
            Math.max(first, second) < this.boundaryNodeCount &&
            this.#states.get(Math.min(first, second), Math.max(first, second)) === WIRE_SIDE
        )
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
        const [ax, ay] = this.#points[first]
        const [bx, by] = this.#points[second]
        const [cx, cy] = this.#points[left]
        const [dx, dy] = this.#points[right]
        const sineLeft = (ax - cx) * (by - cy) - (ay - cy) * (bx - cx)
        const cosineLeft = (ax - cx) * (bx - cx) + (ay - cy) * (by - cy)
        const sineRight = (bx - dx) * (ay - dy) - (by - dy) * (ax - dx)
        const cosineRight = (ax - dx) * (bx - dx) + (ay - dy) * (by - dy)
        // The angles opposite to an edge of a Delaunay mesh add up to at most 180 degrees.
        const sine = sineLeft * cosineRight + cosineLeft * sineRight
        if (!(sine < 0)) {
            return false
        }
        const atLeft = Math.hypot(ax - cx, ay - cy) * Math.hypot(bx - cx, by - cy)
        return sine < -FLIP_TOLERANCE * (atLeft * Math.hypot(ax - dx, ay - dy) * Math.hypot(bx - dx, by - dy))
    }

    /**
     * Returns the corner of a triangle opposite to one of its edges.
     * @param {number} index Triangle index.
     * @param {number} first One end of the edge.
     * @param {number} second Other end of the edge.
     * @returns {number} Node index.
     */
    #apex(index, first, second) {
        return this.#corners[3 * index] + this.#corners[3 * index + 1] + this.#corners[3 * index + 2] - first - second
    }

    /**
     * Stores a triangle and its directed edges.
     * @param {number} index Triangle index.
     * @param {number} first First node in counterclockwise order.
     * @param {number} second Second node.
     * @param {number} third Third node.
     * @returns {void}
     */
    #store(index, first, second, third) {
        this.#corners[3 * index] = first
        this.#corners[3 * index + 1] = second
        this.#corners[3 * index + 2] = third
        this.#isSettled[index] = false
        this.#changed.push(index)
        this.#edges.set(first, second, index)
        this.#edges.set(second, third, index)
        this.#edges.set(third, first, index)
    }
}
