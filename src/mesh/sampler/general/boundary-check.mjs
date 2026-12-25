import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'
import { isSeamWire } from '../../../brep/topology/wires/edge-curves.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { sampleTransferredPlanarWire } from '../planar/transferred-tolerances.mjs'
import { BsplineSurfaceWire } from '../ruled-surfaces/boundaries/bspline-surface-wire.mjs'
import { RuledEdgeSampling } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { SurfaceChart } from './surface-chart.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/** Reads the wires of a face and unrolls them into the parameter plane of its surface. */
export class ParameterLoops {
    /**
     * Reads every wire from its shared edge polygons, so that the face fits its neighbors.
     * @param {object} face Face topology.
     * @param {object} surface Support surface.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @param {{faceChordTolerance: number}} settings Meshing settings with the deflection of the face in document units.
     * @returns {import('./types.mjs').ParameterLoop[]|null} Loops with the material on their left, or null when a wire is open or
     *     has no usable polygon.
     */
    static resolve(face, surface, chart, settings) {
        const loops = []
        for (const bound of face.bounds) {
            if (bound.loopType === 'vertex') {
                // A single point bounds no area. It only shows a place of the face.
                if (Array.isArray(bound.vertex)) {
                    loops.push(ParameterLoops.#markPoint(bound.vertex, chart))
                }
                continue
            }
            if (!ParameterLoops.#isClosed(bound, settings.faceChordTolerance)) {
                return null
            }
            const samples = ParameterLoops.#sampleWire(bound, surface, chart, settings)
            const unrolled = samples.length >= 3 ? ParameterLoops.unroll(samples, chart) : null
            if (!unrolled || !ParameterLoops.#followsSurface(unrolled, chart, settings.faceChordTolerance)) {
                return null
            }
            const loop = ParameterLoops.#joinCrossedEnds(unrolled, chart.periods)
            // A bound runs with the material on its left when seen against the face normal. The parameter
            // plane is seen against the surface normal.
            const materialOnLeft = (bound.sameSense !== false) === (face.sameSense !== false)
            loops.push({ ...(materialOnLeft ? loop : ParameterLoops.reverse(loop)), isSeam: isSeamWire(bound.edges) })
        }
        return loops
    }

    /**
     * Describes a point of a face without an edge.
     * @param {number[]} position XYZ position in document units.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @returns {import('./types.mjs').ParameterLoop} Loop with one node.
     */
    static #markPoint(position, chart) {
        const uv = chart.project(position)
        const pole = chart.poleAt(position) !== null
        return { nodes: [{ position, uv, ...(pole ? { pole } : {}) }], turns: [0, 0], isSeam: true }
    }

    /**
     * Turns the direction of a loop around.
     * @param {import('./types.mjs').ParameterLoop} loop Unrolled wire.
     * @returns {import('./types.mjs').ParameterLoop} New loop with the same nodes in the opposite order.
     */
    static reverse(loop) {
        return { nodes: loop.nodes.toReversed(), turns: loop.turns.map((turn) => -turn) }
    }

    /**
     * Tests whether each edge of a wire starts where the previous one ends.
     * @param {{edges: {start: number[], end: number[]}[]}} bound Face bound with its edges in traversal order.
     * @param {number} tolerance Largest gap in document units that stays invisible.
     * @returns {boolean} Whether the wire has edges and no gap.
     */
    static #isClosed(bound, tolerance) {
        return (
            bound.edges.length > 0 &&
            bound.edges.every((edge, index) => {
                const { start } = bound.edges[(index + 1) % bound.edges.length]
                return Math.hypot(...edge.end.map((value, axis) => value - start[axis])) <= tolerance
            })
        )
    }

    /**
     * Joins the shared polygons of all edges of a wire.
     * @param {object} bound Face bound with its edges in traversal order.
     * @param {object} surface Support surface.
     * @param {object} settings Meshing settings.
     * @returns {number[][]} Positions in the direction of the wire without the repeated end of each edge.
     */
    static samplePolygon(bound, surface, settings) {
        const positions = []
        for (const edge of bound.edges) {
            const polygon = RuledEdgeSampling.recallEdgePoints(edge, surface, settings)
            for (const position of ParameterLoops.#runsBackward(polygon, edge) ? polygon.toReversed() : polygon) {
                if (positions.length === 0 || !PlanarGeometry.pointsEqual(positions.at(-1), position)) {
                    positions.push(position)
                }
            }
        }
        while (positions.length > 1 && PlanarGeometry.pointsEqual(positions[0], positions.at(-1))) {
            positions.pop()
        }
        return positions
    }

    /**
     * Samples a wire in its own direction.
     * @param {object} bound Closed face bound.
     * @param {object} surface Support surface.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @param {object} settings Meshing settings.
     * @returns {{position: number[], uv: number[]}[]} Nodes without the repeated end.
     */
    static #sampleWire(bound, surface, chart, settings) {
        const positions = ParameterLoops.samplePolygon(bound, surface, settings)
        // The stored parameter curves give more exact parameters than a projection of the nodes.
        const samples =
            sampleTransferredPlanarWire(bound, surface, settings) ??
            BsplineSurfaceWire.sampleWireReplay(bound, surface, settings)?.classifierLoop
        if (samples?.length >= 3 && positions.length >= 3) {
            return ParameterLoops.#runsAlong(samples, positions) ? samples : samples.toReversed()
        }
        return positions.map((position) => ({ position, uv: chart.project(position) }))
    }

    /**
     * Compares the direction of two polygons of the same wire. Stored parameter curves follow the direction of the forward face.
     * @param {{position: number[]}[]} samples Closed polygon to test.
     * @param {number[][]} positions Closed polygon in the direction of the wire.
     * @returns {boolean} Whether both run in the same direction.
     */
    static #runsAlong(samples, positions) {
        const [first, second, third] = [0, 1, 2].map((part) => {
            const target = positions[Math.floor((part * positions.length) / 3)]
            const distances = samples.map(({ position }) => Math.hypot(...position.map((value, axis) => value - target[axis])))
            return distances.indexOf(LongLists.minimum(distances))
        })
        const { length } = samples
        return (second - first + length) % length <= (third - first + length) % length
    }

    /**
     * Tests whether the polygon of a closed edge runs against the edge. Such an edge starts and ends at one vertex, and some
     * polygons of closed curves keep the direction of the curve.
     * @param {number[][]} polygon Sampled edge points.
     * @param {object} edge Edge occurrence with its curve.
     * @returns {boolean} Whether the polygon has to be reversed.
     */
    static #runsBackward(polygon, edge) {
        if (polygon.length < 3 || !PlanarGeometry.pointsEqual(polygon[0], polygon.at(-1))) {
            return false
        }
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        // The curve can have a corner at the vertex, so the middle of the polygon is compared.
        const middle = polygon[polygon.length >> 1]
        const chord = Vector3.subtract(polygon[(polygon.length >> 1) + 1], middle)
        const tangent = CurveGeometry.evaluateTangent(curve, CurveGeometry.findClosestParameter(curve, middle))
        return Vector3.dot(tangent, chord) > 0 === (edge.curveMatchesEdgeOrientation === false)
    }

    /**
     * Removes the period jumps between the nodes of a wire.
     * @param {{position: number[], uv: number[]}[]} samples Wire samples without the repeated end.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @returns {import('./types.mjs').ParameterLoop|null} Unrolled loop, or null when all nodes lie on a pole.
     */
    static unroll(samples, chart) {
        const poles = samples.map(({ position }) => chart.poleAt(position))
        const start = poles.indexOf(null)
        if (start < 0) {
            return null
        }
        const first = { position: samples[start].position, uv: samples[start].uv.slice() }
        const nodes = [first]
        let departure = -1
        for (let step = 1; step <= samples.length; step += 1) {
            const index = (start + step) % samples.length
            const { position, uv } = samples[index]
            const previous = nodes.at(-1)
            const pole = poles[index]
            if (pole) {
                // The parameter along a collapsed line is free. The wire arrives with that of its previous node.
                if (!previous.pole) {
                    // The corner of the wire can lie slightly beside the pole. The neighbors have this corner, so the pole takes its place.
                    pole.position = position
                    nodes.push({ position, uv: ParameterLoops.#onPole(previous.uv, pole, chart), pole: true })
                }
                continue
            }
            const next = { position, uv: ParameterLoops.#continue(previous, { position, uv }, chart) }
            if (previous.pole) {
                // It leaves with the parameter of its next node.
                departure = nodes.length
                nodes.push({
                    position: previous.position,
                    uv: ParameterLoops.#onPole(next.uv, poles[(index + samples.length - 1) % samples.length], chart),
                    pole: true
                })
            }
            nodes.push(next)
        }

        const end = nodes.pop()
        const turns = chart.periods.map((period, axis) => (period ? Math.round((end.uv[axis] - first.uv[axis]) / period) : 0))
        if (departure > 0 && turns.some(Boolean)) {
            // A wire through a pole does not run around it. The collapsed line takes the way in the other direction.
            for (const node of nodes.slice(departure)) {
                node.uv = node.uv.map((value, axis) => value - turns[axis] * (chart.periods[axis] ?? 0))
            }
            return { nodes, turns: [0, 0] }
        }
        return { nodes, turns }
    }

    /**
     * Keeps a single node at each vertex beside which the loop crosses itself. Curves end near their common vertex, not exactly on it.
     * In the parameter plane, one of them can then run through the other one before both reach their ends.
     * @param {import('./types.mjs').ParameterLoop} loop Unrolled wire with one node for each end of an edge.
     * @param {(number|null)[]} periods Periods of the surface in U and V.
     * @returns {import('./types.mjs').ParameterLoop} The given loop, or a new one without the second node of such vertices.
     */
    static #joinCrossedEnds(loop, periods) {
        const { nodes, turns } = loop
        /**
         * Reads the parameters of a node.
         * @param {number} index Position in the loop, which can lie one round before or behind it.
         * @returns {number[]} Parameters in the period in which the loop reaches the node.
         */
        const locate = (index) => {
            const round = Math.floor(index / nodes.length)
            const { uv } = nodes[index - round * nodes.length]
            return uv.map((value, axis) => value + round * turns[axis] * (periods[axis] ?? 0))
        }
        const kept = nodes.filter((node, index) => {
            if (node.pole || !PlanarGeometry.pointsEqual(node.position, nodes.at(index - 1).position)) {
                return true
            }
            const [before, end, start, after] = [-2, -1, 0, 1].map((step) => locate(index + step))
            return !ParameterLoops.#areApart(before, end, start, after) || !ParameterLoops.#areApart(start, after, before, end)
        })
        return kept.length === nodes.length ? loop : { nodes: kept, turns }
    }

    /**
     * Tests whether two points lie on different sides of a line.
     * @param {number[]} from Start of the line.
     * @param {number[]} to End of the line.
     * @param {number[]} first Point to test.
     * @param {number[]} second Point to test.
     * @returns {boolean} False when one of the points lies on the line.
     */
    static #areApart(from, to, first, second) {
        return PlanarGeometry.signedTriangleArea2D(from, to, first) * PlanarGeometry.signedTriangleArea2D(from, to, second) < 0
    }

    /**
     * Tests whether the sides of a loop run along the wire on the surface as well. When a surface comes close to itself, a node can
     * get the parameters of the wrong part.
     * @param {import('./types.mjs').ParameterLoop} loop Unrolled wire.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @param {number} tolerance Deflection of the face in document units.
     * @returns {boolean} Whether the surface point halfway along each side is no farther from the chord than the length of the chord.
     */
    static #followsSurface({ nodes, turns }, chart, tolerance) {
        return nodes.every((node, index) => {
            const next = nodes[(index + 1) % nodes.length]
            const isLast = index === nodes.length - 1
            const uv = isLast ? next.uv.map((value, axis) => value + turns[axis] * (chart.periods[axis] ?? 0)) : next.uv
            const length = Math.hypot(...next.position.map((value, axis) => value - node.position[axis]))
            return ParameterLoops.#chordGap(node, next.position, uv, chart) <= length + 2 * tolerance
        })
    }

    /**
     * Moves parameters onto a collapsed line.
     * @param {number[]} uv Parameters of a neighboring node.
     * @param {import('./types.mjs').SurfacePole} pole Collapsed line.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @returns {number[]} Parameters on the line in the period of the neighbor.
     */
    static #onPole(uv, pole, chart) {
        const onPole = uv.map((value, axis) => (axis === pole.axis ? pole.value : value))
        return chart.continueFrom(onPole, uv)
    }

    /**
     * Finds the period of a node in which the wire continues. A long step can be shorter in space when it takes the other way
     * around the surface, so the surface point halfway decides.
     * @param {import('./types.mjs').ChartNode} previous Previous node of the wire.
     * @param {{position: number[], uv: number[]}} sample Next sample in any period.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @returns {number[]} Parameters next to those of the previous node.
     */
    static #continue(previous, sample, chart) {
        let uv = chart.continueFrom(sample.uv, previous.uv)
        for (const [axis, period] of chart.periods.entries()) {
            const step = uv[axis] - previous.uv[axis]
            if (!period || previous.pole || Math.abs(step) <= period / 4) {
                continue
            }
            const other = uv.slice()
            other[axis] -= Math.sign(step) * period
            if (
                ParameterLoops.#chordGap(previous, sample.position, other, chart) <
                ParameterLoops.#chordGap(previous, sample.position, uv, chart)
            ) {
                uv = other
            }
        }
        return uv
    }

    /**
     * Measures how far the surface is from the middle of a chord.
     * @param {import('./types.mjs').ChartNode} previous Start of the chord.
     * @param {number[]} position End of the chord.
     * @param {number[]} uv Assumed parameters of the end.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @returns {number} Distance in document units.
     */
    static #chordGap(previous, position, uv, chart) {
        const middle = chart.evaluate(uv.map((value, axis) => 0.5 * (value + previous.uv[axis]))).position
        return Math.hypot(...middle.map((value, axis) => value - 0.5 * (position[axis] + previous.position[axis])))
    }
}

const MAXIMUM_GAP = 0.02
const MAXIMUM_RELATIVE_DEFLECTION = 0.02
const INTEGRAL_COUNT = 11
const MAXIMUM_CELL_COUNT = 20000
const RELATIVE_POINT_TOLERANCE = 1e-3
const DIRECTION_SAMPLES = 32
const REVERSED_WIRE_GAIN = 0.9
const RELATIVE_LENGTH_TOLERANCE = 0.02

/**
 * Tests whether the mesh of a face covers exactly the part of the surface between the wires that bound the face.
 *
 * The first test takes a small part of the meshing time. By Stokes' theorem, the integral of a source-free field over a surface
 * depends only on the boundary of the surface. The integrals of three constant and eight linear fields are exact for flat triangles
 * and for straight wire sides. They agree to rounding when the mesh ends at the wires. They differ when the mesh covers a hole,
 * misses a part of the face or covers a part twice.
 *
 * Two correct meshes can still differ in these integrals. A seam divides a closed curve, so its polygon gets other nodes. A file
 * can also state a hole in the wrong direction. The second test therefore looks up the open sides of the mesh and compares their
 * course with that of the wires. When one of the wires runs against its open sides, either the file is wrong, or the mesh fills this
 * hole twice instead of leaving it out. A second mesh can tell which of them is the case.
 *
 * On a surface without a border, both parts beside a wire have the same boundary. The direction of the wires then tells which of
 * them is the face. All integrals vanish when the wires are spread evenly over the surface, as six equal holes on the axes of a
 * sphere are. The sides that a mesh shares with the wires tell the direction in this case. A wire that contains a seam tells it
 * better, because only one of both parts has this seam inside.
 */
export class BoundaryCheck {
    #face
    #surface
    #polygons
    #integrals
    #origin
    #extent = 0
    #perimeter = 0
    #deflection

    /**
     * Samples the wires of a face.
     * @param {object} face Face topology.
     * @param {object} surface Support surface.
     * @param {{faceChordTolerance: number}} settings Meshing settings with the deflection of the face in document units.
     */
    constructor(face, surface, settings) {
        this.#face = face
        this.#surface = surface
        this.#polygons = face.bounds.map((bound) => ({
            positions: ParameterLoops.samplePolygon(bound, surface, settings),
            direction: bound.sameSense === false ? -1 : 1
        }))
        // A reference point on the face keeps rounding errors small.
        this.#origin = this.#polygons.find(({ positions }) => positions.length > 0)?.positions[0] ?? [0, 0, 0]
        for (const { positions } of this.#polygons) {
            for (let index = 0; index < positions.length; index += 1) {
                this.#perimeter += BoundaryCheck.#distance(positions[index], positions[(index + 1) % positions.length])
                this.#extent = Math.max(this.#extent, BoundaryCheck.#distance(positions[index], this.#origin))
            }
        }
        // A large edge tolerance also raises the deflection. It must not hide a gap that is large compared with the face.
        this.#deflection = Math.min(settings.faceChordTolerance, MAXIMUM_RELATIVE_DEFLECTION * this.#extent)
        this.#integrals = this.#polygons.map((polygon) => this.#integrateWire(polygon))
    }

    /**
     * Compares a mesh with the wires.
     * @param {{positions: number[][], indices: ArrayLike<number>}} sample Mesh of the face in document units.
     * @returns {{endsAtWires: boolean, hasReversedWire: boolean, gap: number}} Whether the mesh runs from wire to wire on the side of
     *     the material, whether one of the wires seems to run against the others, and the relative difference of the integrals. A face
     *     without edges has no wire to compare.
     */
    compare(sample) {
        if (this.#perimeter === 0) {
            return { endsAtWires: true, hasReversedWire: false, gap: 0 }
        }
        const mesh = this.#integrateMesh(sample)
        // The export turns the triangles later, so a mesh can still have the direction of its surface.
        const [forward, backward] = [1, -1].map((direction) => this.#subtractWires(mesh, direction))
        const [forwardGap, backwardGap] = [forward, backward].map((rest) => this.#relate(rest))
        const isForward = forwardGap <= backwardGap
        const gap = Math.min(forwardGap, backwardGap)
        const isExact = gap <= MAXIMUM_GAP
        // The integrals of symmetrical wires can vanish. Then they do not tell the direction.
        const isUndecided = Math.max(forwardGap, backwardGap) <= MAXIMUM_GAP
        return {
            endsAtWires: (isExact || this.#hasWiresAsBorder(sample)) && this.#isOnMaterialSide(sample, isUndecided ? null : isForward),
            hasReversedWire: !isExact && this.#isReversalBetter(isForward ? forward : backward, isForward ? 1 : -1),
            gap
        }
    }

    /**
     * Measures the area of a mesh.
     * @param {{positions: number[][], indices: ArrayLike<number>}} sample Mesh of a face.
     * @returns {number} Sum of all triangle areas.
     */
    static measureArea({ positions, indices }) {
        let area = 0
        for (let index = 0; index < indices.length; index += 3) {
            const [a, b, c] = [positions[indices[index]], positions[indices[index + 1]], positions[indices[index + 2]]]
            area += Math.hypot(...BoundaryCheck.#areaVector(a, b, c))
        }
        return area
    }

    /**
     * Tests on which side of the wires a mesh lies. This matters only on a surface without a border.
     * @param {{positions: number[][], indices: ArrayLike<number>}} sample Mesh of the face in document units.
     * @param {boolean|null} isForward Whether the triangles have the direction of the wires, or null when the integrals do not tell it.
     * @returns {boolean} Whether the mesh covers the part of the surface that the wires enclose.
     */
    #isOnMaterialSide(sample, isForward) {
        if (SurfaceChart.isUnlimited(this.#surface)) {
            return true
        }
        const chart = new SurfaceChart(this.#surface, RELATIVE_POINT_TOLERANCE * this.#deflection)
        if (!chart.isClosed) {
            return true
        }
        const isDirected = isForward ?? this.#hasDirectionOfWires(sample)
        return (
            isDirected === null ||
            BoundaryCheck.#isAlongNormal(sample, chart) === (isDirected === (this.#face.sameSense !== false)) ||
            this.#containsSeam(sample)
        )
    }

    /**
     * Compares the direction of the triangles with that of the wires along their common sides.
     * @param {{positions: number[][], indices: ArrayLike<number>}} sample Mesh of the face in document units.
     * @returns {boolean|null} Whether most of these sides have the same direction in the mesh and in the wires, or null when neither
     *     direction prevails.
     */
    #hasDirectionOfWires(sample) {
        const name = this.#createSideNaming()
        const names = new Set(this.#removeOpposites(this.#listWireSides()).map(name))
        const border = this.#removeOpposites(BoundaryCheck.#listMeshSides(sample))
        const along = border.filter((side) => names.has(name(side))).length
        const against = border.filter(([start, end]) => names.has(name([end, start]))).length
        return along === against ? null : along > against
    }

    /**
     * Tests whether a mesh runs along a seam. A wire that follows an edge in both directions encloses it, even when the file states
     * the wrong direction for the wire.
     * @param {{positions: number[][], indices: ArrayLike<number>}} sample Mesh of the face in document units.
     * @returns {boolean} Whether one of the wires has a seam and triangles meet along all of its sides.
     */
    #containsSeam(sample) {
        const name = this.#createSideNaming()
        const seam = this.#polygons.flatMap((polygon) => {
            const sides = BoundaryCheck.#listPolygonSides(polygon)
            const names = new Set(sides.map(name))
            return sides.filter(([start, end]) => names.has(name([end, start])))
        })
        const names = new Set(BoundaryCheck.#listMeshSides(sample).map(name))
        return seam.length > 0 && seam.every((side) => names.has(name(side)))
    }

    /**
     * Compares the direction of the triangles with that of the surface.
     *
     * Some triangles of a coarse mesh can run against a thin tube. Therefore, triangles from the whole mesh decide together.
     * @param {{positions: number[][], indices: ArrayLike<number>}} sample Mesh of the face in document units.
     * @param {SurfaceChart} chart Parameter plane of the surface.
     * @returns {boolean} Whether the triangles run counterclockwise around the surface normal.
     */
    static #isAlongNormal({ positions, indices }, chart) {
        const step = 3 * Math.ceil(indices.length / (3 * DIRECTION_SAMPLES))
        let flux = 0
        for (let index = 0; index < indices.length; index += step) {
            const corners = [0, 1, 2].map((corner) => positions[indices[index + corner]])
            const center = [0, 1, 2].map((axis) => (corners[0][axis] + corners[1][axis] + corners[2][axis]) / 3)
            const { normal } = chart.evaluate(chart.project(center))
            flux += BoundaryCheck.#areaVector(...corners).reduce((sum, value, axis) => sum + value * normal[axis], 0)
        }
        return flux >= 0
    }

    /**
     * Lists the sides of all wire polygons.
     * @returns {[number[], number[]][]} Start and end of every side. The material lies on the left according to the file.
     */
    #listWireSides() {
        return this.#polygons.flatMap((polygon) => BoundaryCheck.#listPolygonSides(polygon))
    }

    /**
     * Lists the sides of one wire polygon.
     * @param {{positions: number[][], direction: number}} polygon Closed polygon, with the direction -1 when the wire runs backward.
     * @returns {[number[], number[]][]} Start and end of every side.
     */
    static #listPolygonSides({ positions, direction }) {
        return positions.map((position, index) => {
            const next = positions[(index + 1) % positions.length]
            return direction > 0 ? [position, next] : [next, position]
        })
    }

    /**
     * Lists the sides of all triangles.
     * @param {{positions: number[][], indices: ArrayLike<number>}} sample Mesh of the face in document units.
     * @returns {[number[], number[]][]} Start and end of every side.
     */
    static #listMeshSides({ positions, indices }) {
        return Array.from(indices, (from, index) => [positions[from], positions[indices[index % 3 === 2 ? index - 2 : index + 1]]])
    }

    /**
     * Subtracts the integrals along all wires from those over a mesh.
     * @param {Float64Array} mesh Integrals over the mesh.
     * @param {number} direction 1 when the triangles have the direction of the wires, otherwise -1.
     * @returns {Float64Array} Remaining integrals, zero when both agree.
     */
    #subtractWires(mesh, direction) {
        const rest = new Float64Array(INTEGRAL_COUNT)
        for (let index = 0; index < INTEGRAL_COUNT; index += 1) {
            let sum = 0
            for (const wire of this.#integrals) {
                sum += wire[index]
            }
            rest[index] = mesh[index] - direction * sum
        }
        return rest
    }

    /**
     * Relates integrals to those over a strip along the wires. Its width is the deflection.
     * @param {Float64Array} integrals Difference between a mesh and the wires.
     * @returns {number} Largest ratio.
     */
    #relate(integrals) {
        const strip = this.#perimeter * this.#deflection
        let largest = 0
        for (let index = 0; index < INTEGRAL_COUNT; index += 1) {
            // The linear fields grow with the distance from the origin.
            largest = Math.max(largest, Math.abs(integrals[index]) / (index < 3 ? strip : strip * this.#extent))
        }
        return largest
    }

    /**
     * Tests whether the mesh fits better to the wires when one of them is turned around.
     * @param {Float64Array} rest Difference between the integrals over the mesh and along the wires.
     * @param {number} direction Direction of the triangles in this difference.
     * @returns {boolean} Whether one wire runs against the open sides of the mesh.
     */
    #isReversalBetter(rest, direction) {
        const gap = REVERSED_WIRE_GAIN * this.#relate(rest)
        return this.#integrals.some((wire) => this.#relate(rest.map((value, index) => value + 2 * direction * wire[index])) < gap)
    }

    /**
     * Compares the course of the open mesh sides with that of the wires.
     * @param {{positions: number[][], indices: ArrayLike<number>}} sample Mesh of the face in document units.
     * @returns {boolean} Whether each open side runs along a wire and each wire along open sides, with the same length in total.
     */
    #hasWiresAsBorder(sample) {
        const border = this.#removeOpposites(BoundaryCheck.#listMeshSides(sample))
        const wires = this.#removeOpposites(this.#listWireSides())
        const [length, wireLength] = [border, wires].map((sides) =>
            sides.reduce((sum, [start, end]) => sum + BoundaryCheck.#distance(start, end), 0)
        )
        // The polygons of a circle with six and with seven nodes differ by 1.5 percent. A mesh that leaves out whole triangles around a
        // hole can stay close to the wire, but its border is longer.
        if (Math.abs(length - wireLength) > RELATIVE_LENGTH_TOLERANCE * wireLength) {
            return false
        }
        // Two polygons of one curve are at most two deflections apart. The lower limit bounds the work for tiny deflections.
        const size = Math.max(2 * this.#deflection, this.#perimeter / MAXIMUM_CELL_COUNT)
        const [meshCells, wireCells] = [border, wires].map((sides) => this.#collectCells(sides, size))
        return BoundaryCheck.#areCovered(meshCells, wireCells) && BoundaryCheck.#areCovered(wireCells, meshCells)
    }

    /**
     * Removes pairs of sides that run along each other in opposite directions. Two triangles share such a side, and a wire runs
     * along a seam twice.
     * @param {[number[], number[]][]} sides Start and end of every side.
     * @returns {[number[], number[]][]} Sides without a counterpart.
     */
    #removeOpposites(sides) {
        const identify = this.#createNodeNumbering()
        const open = new Map()
        for (const side of sides) {
            const [from, to] = side.map(identify)
            const opposites = open.get(`${to},${from}`)
            if (opposites?.length > 0) {
                opposites.pop()
            } else if (from !== to) {
                const key = `${from},${to}`
                open.set(key, [...(open.get(key) ?? []), side])
            }
        }
        return [...open.values()].flat()
    }

    /**
     * Prepares numbers for positions. Nodes on both sides of a seam have the same position and get the same number.
     * @returns {(position: number[]) => number} Function that returns the number of a position.
     */
    #createNodeNumbering() {
        const unit = this.#deflection / 1000
        const nodes = new Map()
        return (position) => {
            const key = position.map((value) => Math.round(value / unit)).join()
            if (!nodes.has(key)) {
                nodes.set(key, nodes.size)
            }
            return nodes.get(key)
        }
    }

    /**
     * Prepares names for polygon sides.
     * @returns {(side: [number[], number[]]) => string} Function that returns the name of a side. Sides from the same position to the
     *     same position have the same name.
     */
    #createSideNaming() {
        const identify = this.#createNodeNumbering()
        return ([start, end]) => `${identify(start)},${identify(end)}`
    }

    /**
     * Collects the cells of a cubic grid through which polygon sides run.
     * @param {[number[], number[]][]} sides Start and end of every side.
     * @param {number} size Width of a cell.
     * @returns {Map<string, number[]>} Cell indices by key.
     */
    #collectCells(sides, size) {
        const cells = new Map()
        for (const [start, end] of sides) {
            const steps = Math.max(1, Math.ceil(BoundaryCheck.#distance(start, end) / size))
            for (let step = 0; step <= steps; step += 1) {
                const cell = start.map((value, axis) =>
                    Math.floor((value + ((end[axis] - value) * step) / steps - this.#origin[axis]) / size)
                )
                cells.set(cell.join(), cell)
            }
        }
        return cells
    }

    /**
     * Tests whether a course runs next to another one.
     * @param {Map<string, number[]>} cells Cells of the course to test.
     * @param {Map<string, number[]>} others Cells of the other course.
     * @returns {boolean} Whether each cell has a cell of the other course in its neighborhood.
     */
    static #areCovered(cells, others) {
        const steps = [0, -1, 1]
        return [...cells.values()].every(([x, y, z]) =>
            steps.some((dx) => steps.some((dy) => steps.some((dz) => others.has(`${x + dx},${y + dy},${z + dz}`))))
        )
    }

    /**
     * Integrates all fields along a wire. Over a closed wire, the sums equal the integrals over a surface inside the wire.
     *
     * A face adds the terms of all its sides and triangles, so both sums are written out without an array for each term.
     * @param {{positions: number[][], direction: number}} polygon Closed polygon with its direction.
     * @returns {Float64Array} Line integrals in the same order as those over a mesh.
     */
    #integrateWire({ positions, direction }) {
        const originX = this.#origin[0]
        const originY = this.#origin[1]
        const originZ = this.#origin[2]
        let areaX = 0
        let areaY = 0
        let areaZ = 0
        let xAy = 0
        let yAx = 0
        let yAz = 0
        let zAy = 0
        let zAx = 0
        let xAz = 0
        let xAxMinusYAy = 0
        let yAyMinusZAz = 0
        for (let index = 0; index < positions.length; index += 1) {
            const next = index + 1 < positions.length ? index + 1 : 0
            const start = positions[direction > 0 ? index : next]
            const end = positions[direction > 0 ? next : index]
            const x = start[0] - originX
            const y = start[1] - originY
            const z = start[2] - originZ
            const toX = end[0] - originX
            const toY = end[1] - originY
            const toZ = end[2] - originZ
            const dx = toX - x
            const dy = toY - y
            const dz = toZ - z
            // Half of the mean square along the side.
            const squareX = (x * x + x * toX + toX * toX) / 6
            const squareY = (y * y + y * toY + toY * toY) / 6
            const squareZ = (z * z + z * toZ + toZ * toZ) / 6
            areaX += (y * toZ - z * toY) / 2
            areaY += (z * toX - x * toZ) / 2
            areaZ += (x * toY - y * toX) / 2
            xAy += -squareX * dz
            yAx += squareY * dz
            yAz += -squareY * dx
            zAy += squareZ * dx
            zAx += -squareZ * dy
            xAz += squareX * dy
            // The mean product of two coordinates along the side.
            xAxMinusYAy += ((2 * (x * y + toX * toY) + x * toY + toX * y) / 6) * dz
            yAyMinusZAz += ((2 * (y * z + toY * toZ) + y * toZ + toY * z) / 6) * dx
        }
        return Float64Array.of(areaX, areaY, areaZ, xAy, yAx, yAz, zAy, zAx, xAz, xAxMinusYAy, yAyMinusZAz)
    }

    /**
     * Integrates all fields over a mesh.
     * @param {{positions: number[][], indices: ArrayLike<number>}} sample Mesh in document units.
     * @returns {Float64Array} Area vector, followed by the moments xAy, yAx, yAz, zAy, zAx, xAz, xAx - yAy and yAy - zAz.
     */
    #integrateMesh({ positions, indices }) {
        const originX = this.#origin[0]
        const originY = this.#origin[1]
        const originZ = this.#origin[2]
        let areaX = 0
        let areaY = 0
        let areaZ = 0
        let xAy = 0
        let yAx = 0
        let yAz = 0
        let zAy = 0
        let zAx = 0
        let xAz = 0
        let xAxMinusYAy = 0
        let yAyMinusZAz = 0
        for (let index = 0; index < indices.length; index += 3) {
            const first = positions[indices[index]]
            const second = positions[indices[index + 1]]
            const third = positions[indices[index + 2]]
            const ux = second[0] - first[0]
            const uy = second[1] - first[1]
            const uz = second[2] - first[2]
            const vx = third[0] - first[0]
            const vy = third[1] - first[1]
            const vz = third[2] - first[2]
            // The normal of the triangle, as long as its area.
            const nx = (uy * vz - uz * vy) / 2
            const ny = (uz * vx - ux * vz) / 2
            const nz = (ux * vy - uy * vx) / 2
            const x = (first[0] + second[0] + third[0]) / 3 - originX
            const y = (first[1] + second[1] + third[1]) / 3 - originY
            const z = (first[2] + second[2] + third[2]) / 3 - originZ
            areaX += nx
            areaY += ny
            areaZ += nz
            xAy += x * ny
            yAx += y * nx
            yAz += y * nz
            zAy += z * ny
            zAx += z * nx
            xAz += x * nz
            xAxMinusYAy += x * nx - y * ny
            yAyMinusZAz += y * ny - z * nz
        }
        return Float64Array.of(areaX, areaY, areaZ, xAy, yAx, yAz, zAy, zAx, xAz, xAxMinusYAy, yAyMinusZAz)
    }

    /**
     * Computes the area vector of a triangle.
     * @param {number[]} first First corner.
     * @param {number[]} second Second corner.
     * @param {number[]} third Third corner.
     * @returns {number[]} Vector along the normal of the counterclockwise side, as long as the area.
     */
    static #areaVector(first, second, third) {
        const [ux, uy, uz] = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
        const [vx, vy, vz] = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
        return [(uy * vz - uz * vy) / 2, (uz * vx - ux * vz) / 2, (ux * vy - uy * vx) / 2]
    }

    /**
     * Measures the distance between two points.
     * @param {number[]} first First point.
     * @param {number[]} second Second point.
     * @returns {number} Distance.
     */
    static #distance(first, second) {
        return Math.hypot(second[0] - first[0], second[1] - first[1], second[2] - first[2])
    }
}
