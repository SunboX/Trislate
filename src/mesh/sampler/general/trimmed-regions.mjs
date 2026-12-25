import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { MultiwireFrontier } from '../triangulation/frontier.mjs'
import { ParameterLoops } from './boundary-check.mjs'
import { HoleRoute, SeamGeometry } from './hole-route.mjs'
import { LongLists, PeriodicOrder } from '../../../runtime/data-utils.mjs'

const MAX_LINE_LEVEL = 11
const POLE_NODES = 24
// A full turn starts and ends at the same point, so its middle alone does not show how far it leads.
const CLOSED_SIDE_PARTS = 4
const SEAM_CANDIDATES_PER_NODE = 3
// A seam along a parameter line needs the fewest nodes, so a short detour across is better than a slanted seam.
const SLANT_COST = 10
const SHIFT_TOLERANCE = 1e-6

/**
 * Joins the wires of a face to one simply bounded region of the parameter plane.
 *
 * A wire that closes in the parameter plane bounds the region or a hole. A wire that runs once around the surface is a ring. Two
 * rings enclose a band, which a seam cuts open. A collapsed parameter line or a line of the natural boundary replaces a missing ring.
 * The code calls the parameter in which a ring runs "along". The parameter "across" grows towards the left of a ring that runs forward.
 */
export class TrimmedRegions {
    #chart
    #limits
    /** @type {import('./types.mjs').ParameterLoop[]} Wires without a border. They only show where the face lies. */
    #seams = []

    /**
     * Prepares the assembly for one surface.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @param {import('./types.mjs').RefinementLimits} limits Limits for the subdivision of the face.
     */
    constructor(chart, limits) {
        this.#chart = chart
        // The sides of a seam stay as they are, however close other nodes come to them. Triangles would cross sides that leave its line.
        this.#limits = { ...limits, drift: limits.deflection }
    }

    /**
     * Combines all wires of a face.
     * @param {import('./types.mjs').ParameterLoop[]} loops Unrolled wires with the material on their left.
     * @returns {import('./types.mjs').TrimmedRegion|null} Region with its holes, or null when the wires do not bound exactly one.
     */
    assemble(loops) {
        this.#seams = loops.filter((loop) => loop.isSeam)
        const borders = loops.filter((loop) => !loop.isSeam)
        const rings = borders.filter((loop) => loop.turns.some(Boolean))
        const holes = borders.filter((loop) => !rings.includes(loop))
        if (rings.length === 0) {
            return this.#encloseHoles(holes)
        }
        const axis = rings[0].turns[0] ? 0 : 1
        if (rings.length > 2 || rings.some((ring) => Math.abs(ring.turns[axis]) !== 1 || ring.turns[1 - axis] !== 0)) {
            return null
        }
        const band = rings.length === 2 ? this.#orderRings(rings, axis) : this.#closeAtPole(rings[0], axis)
        return band && this.#cutBand(band, TrimmedRegions.#directHoles(holes), axis)
    }

    /**
     * Describes the part of the surface between constant parameters.
     * @param {number[][]} domains First and last parameter in U and V.
     * @returns {import('./types.mjs').TrimmedRegion} Rectangle of the parameter plane. Its sides share their points where they meet at a
     *     seam or a pole.
     */
    enclose(domains) {
        this.#chart.enter([domains.map(([first]) => first), domains.map(([, last]) => last)])
        const [bottom, top] = [0, 1].map((end) => this.#sampleSide(0, domains, end))
        const [left, right] = [0, 1].map((end) => this.#sampleSide(1, domains, end))
        if (this.#isRepeated(0, domains)) {
            right.splice(0, right.length, ...left.map((node) => TrimmedRegions.#translateNode(node, 0, domains[0][1] - domains[0][0])))
        }
        if (this.#isRepeated(1, domains)) {
            top.splice(0, top.length, ...bottom.map((node) => TrimmedRegions.#translateNode(node, 1, domains[1][1] - domains[1][0])))
        }
        // The horizontal sides supply the corners.
        return { outer: [...bottom, ...right.slice(1, -1), ...top.toReversed(), ...left.slice(1, -1).toReversed()], holes: [] }
    }

    /**
     * Tests whether both ends of a parameter range are the same line of the surface.
     * @param {0|1} axis Parameter.
     * @param {number[][]} domains First and last parameter in U and V.
     * @returns {boolean} Whether the range covers a whole period.
     */
    #isRepeated(axis, domains) {
        const period = this.#chart.periods[axis]
        return period !== null && domains[axis][1] - domains[axis][0] >= (1 - SHIFT_TOLERANCE) * period
    }

    /**
     * Divides one side of a parameter rectangle.
     * @param {0|1} axis Parameter in which the side runs.
     * @param {number[][]} domains First and last parameter in U and V.
     * @param {0|1} end Which limit of the other parameter the side lies on.
     * @returns {import('./types.mjs').ChartNode[]} Nodes in ascending order, including both ends.
     */
    #sampleSide(axis, domains, end) {
        const [first, last] = domains[axis]
        const value = domains[1 - axis][end]
        // Only a closed direction can bring both ends together.
        const parts = this.#chart.periods[axis] === null ? 1 : CLOSED_SIDE_PARTS
        const corners = Array.from({ length: parts + 1 }, (unused, index) => {
            const uv = [value, value]
            uv[axis] = index === parts ? last : first + ((last - first) * index) / parts
            return this.#chart.locate(uv)
        })
        const pole = this.#chart.poleAt(corners[0].position)
        if (pole?.axis === 1 - axis && corners.every(({ position }) => this.#chart.poleAt(position) === pole)) {
            return Array.from({ length: POLE_NODES + 1 }, (unused, index) =>
                TrimmedRegions.#poleNode({ ...pole, value }, index === POLE_NODES ? last : first + ((last - first) * index) / POLE_NODES)
            )
        }
        return corners.flatMap((corner, index) => [
            { position: corner.position, uv: corner.uv },
            ...(index < parts ? this.#sampleLine(corner, corners[index + 1]) : [])
        ])
    }

    /**
     * Handles a face whose wires all close in the parameter plane.
     * @param {import('./types.mjs').ParameterLoop[]} loops Closed loops.
     * @returns {import('./types.mjs').TrimmedRegion|null} Region of the largest loop, or of the whole surface when all loops are holes.
     */
    #encloseHoles(loops) {
        const polygons = loops.map((loop) => loop.nodes.map((node) => node.uv))
        const outerIndex = MultiwireFrontier.selectOuterWire(polygons)
        if (loops.length === 0 || PlanarGeometry.signedArea2D(polygons[outerIndex]) < 0) {
            const outlines = loops.map((loop) => this.#surroundPoles(loop))
            const dividing = outlines.findIndex(Boolean)
            if (dividing >= 0) {
                return this.#placeHoles(
                    outlines[dividing],
                    loops.filter((loop, index) => index !== dividing)
                )
            }
            const isHole = loops.length === 0 || !this.#containsSeam(loops[outerIndex])
            const natural = isHole ? this.#naturalBand(TrimmedRegions.#directHoles(loops)) : null
            if (natural) {
                return this.#cutBand(natural.band, natural.holes, natural.axis)
            }
        }
        return loops.length > 0
            ? this.#placeHoles(
                  loops[outerIndex].nodes,
                  loops.filter((loop, index) => index !== outerIndex)
              )
            : null
    }

    /**
     * Leads a loop around both poles the other way. A loop through both of them divides the surface into two parts, such as a ball from
     * which a slice is cut out. In the parameter plane, only the way along the collapsed lines tells these parts apart. The loop looks like
     * a hole when it takes the short way around the slice.
     * @param {import('./types.mjs').ParameterLoop} loop Closed loop with the material on its left.
     * @returns {import('./types.mjs').ChartNode[]|null} Outer polygon of the part on the left, or null for a loop that meets fewer poles or
     *     already runs around its part.
     */
    #surroundPoles({ nodes }) {
        // The loop has two nodes in a pole. It arrives with the first one and leaves with the second one.
        const [first, second, ...others] = nodes.flatMap((node, index) => (node.pole && nodes.at(index - 1).pole ? [index] : []))
        if (second === undefined || others.length > 0 || PlanarGeometry.signedArea2D(nodes.map(({ uv }) => uv)) >= 0) {
            return null
        }
        const [across, other] = [first, second].map((index) => this.#chart.poleAt(nodes[index].position)?.axis)
        const period = this.#chart.periods[1 - across]
        const height = nodes[second].uv[across] - nodes[first].uv[across]
        if (across !== other || !period || Math.abs(height) <= SHIFT_TOLERANCE) {
            return null
        }
        // The part of the loop between the poles moves by a period to the side on which this adds area.
        const shift = Math.sign(across === 1 ? height : -height) * period
        const moved = nodes.map((node, index) =>
            index >= first && index < second ? TrimmedRegions.#translateNode(node, 1 - across, shift) : node
        )
        return moved.flatMap((node, index) => {
            if (index !== first && index !== second) {
                return [node]
            }
            const from = moved.at(index - 1)
            const way = node.uv[1 - across] - from.uv[1 - across]
            const parts = Math.max(1, Math.ceil((POLE_NODES * Math.abs(way)) / period - SHIFT_TOLERANCE))
            const between = Array.from({ length: parts - 1 }, (unused, part) =>
                TrimmedRegions.#translateNode(from, 1 - across, (way * (part + 1)) / parts)
            )
            return [...between, node]
        })
    }

    /**
     * Tests whether a loop runs along a seam, once in each direction. The face goes on behind the seam, so it lies inside such a loop.
     * A file that states the direction of a hole is wrong.
     * @param {import('./types.mjs').ParameterLoop} loop Closed loop.
     * @returns {boolean} Whether a side of the loop lies one period beside another one that runs against it. A loop that is wider than
     *     the surface, such as a slot that winds around it, has no such sides.
     */
    #containsSeam({ nodes }) {
        const isWide = this.#chart.periods.some((period, axis) => {
            const [low, high] = TrimmedRegions.#rangeOf([{ nodes }], axis)
            return period !== null && high - low >= (1 - SHIFT_TOLERANCE) * period
        })
        if (!isWide) {
            return false
        }
        /**
         * Tests whether the side behind one node runs back along the side before another one.
         * @param {number} start Index of the first node.
         * @param {number} to Index of a node at the same place in another period.
         * @returns {boolean} Whether the other ends of both sides are at the same place as well.
         */
        const runsBack = (start, to) => this.#chart.isRepetition(nodes[(start + 1) % nodes.length], nodes.at(to - 1))
        for (const [first, second] of this.#chart.listRepetitions(nodes)) {
            if (runsBack(first, second) || runsBack(second, first)) {
                return true
            }
        }
        return false
    }

    /**
     * Finds out which of two rings bounds the band from below.
     * @param {import('./types.mjs').ParameterLoop[]} rings Two rings in the same direction of the surface.
     * @param {0|1} axis Parameter in which the rings run.
     * @returns {{lower: import('./types.mjs').ParameterLoop, upper: import('./types.mjs').ParameterLoop}|null} Rings with the band
     *     between them, or null when their directions leave the band open.
     */
    #orderRings(rings, axis) {
        const period = this.#chart.periods[1 - axis]
        if (!period) {
            const [lower, upper] = rings.toSorted(
                (first, second) => TrimmedRegions.#meanAcross(first, axis) - TrimmedRegions.#meanAcross(second, axis)
            )
            return { lower: TrimmedRegions.#direct(lower, axis, 1), upper: TrimmedRegions.#direct(upper, axis, -1) }
        }
        // Two rings divide a surface that closes in both directions into two bands. Only their direction tells which one is meant.
        const lower = rings.find((ring) => ring.turns[axis] === 1)
        const upper = rings.find((ring) => ring.turns[axis] === -1)
        if (!lower || !upper) {
            return null
        }
        const gap = TrimmedRegions.#meanAcross(upper, axis) - TrimmedRegions.#meanAcross(lower, axis)
        return { lower, upper: TrimmedRegions.#translate(upper, 1 - axis, (axis === 0 ? -1 : 1) * Math.floor(gap / period) * period) }
    }

    /**
     * Closes the area on one side of a single ring at a collapsed parameter line.
     * @param {import('./types.mjs').ParameterLoop} ring Ring around the pole.
     * @param {0|1} axis Parameter in which the ring runs.
     * @returns {{lower: import('./types.mjs').ParameterLoop, upper: import('./types.mjs').ParameterLoop}|null} Band between the ring
     *     and the pole, or null when the surface has no pole.
     */
    #closeAtPole(ring, axis) {
        const mean = TrimmedRegions.#meanAcross(ring, axis)
        const period = this.#chart.periods[1 - axis]
        const poles = this.#chart.poles
            .filter((pole) => pole.axis === 1 - axis)
            .flatMap((pole) => {
                const distance = (axis === 0 ? pole.value : -pole.value) - mean
                if (!period) {
                    return [{ pole, distance }]
                }
                // A closed profile leads to the same pole on both sides of the ring.
                const above = Math.floor(distance / period) * period
                return [above, above + period].map((shift) => ({
                    pole: { ...pole, value: pole.value - (axis === 0 ? shift : -shift) },
                    distance: distance - shift
                }))
            })
            .sort((first, second) => Math.abs(first.distance) - Math.abs(second.distance))
        // The material side of the ring decides between two poles. A cone has only one.
        const { pole, distance } = poles.find((entry) => Math.sign(entry.distance) === ring.turns[axis]) ?? poles[0] ?? {}
        if (!pole) {
            return null
        }
        const bounding = TrimmedRegions.#direct(ring, axis, Math.sign(distance))
        const closing = ParameterLoops.reverse({
            nodes: bounding.nodes.map(({ uv }) => TrimmedRegions.#poleNode(pole, uv[axis])),
            turns: bounding.turns
        })
        return distance > 0 ? { lower: bounding, upper: closing } : { lower: closing, upper: bounding }
    }

    /**
     * Describes a surface that closes on itself as a band between the lines of its natural boundary.
     * @param {import('./types.mjs').ParameterLoop[]} holes Loops that the lines must not cross.
     * @returns {{axis: 0|1, band: {lower: import('./types.mjs').ParameterLoop, upper: import('./types.mjs').ParameterLoop}, holes:
     *     import('./types.mjs').ParameterLoop[]}|null} Band around the whole surface with the holes between its lines, or null for an open
     *     surface.
     */
    #naturalBand(holes) {
        for (const axis of [0, 1]) {
            const [along, across] = [this.#chart.periods[axis], this.#chart.periods[1 - axis]]
            if (!along) {
                continue
            }
            const start = this.#chart.limits[axis][0]
            const turns = [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0]
            let rings = null
            const poles = this.#chart.poles.filter((pole) => pole.axis === 1 - axis).sort((first, second) => first.value - second.value)
            if (poles.length === 2) {
                const mark = [...this.#seams, ...holes].find((loop) => loop.nodes.some((node) => !node.pole))
                if (across && mark) {
                    // The axis divides a closed profile into two parts. A seam or a hole shows which of them is the face.
                    const [low, high] = TrimmedRegions.#rangeOf([mark], 1 - axis)
                    const height = 0.5 * (low + high) - poles[0].value
                    if (height - Math.floor(height / across) * across > poles[1].value - poles[0].value) {
                        const [first] = poles.splice(0, 1)
                        poles.push({ ...first, value: first.value + across })
                    }
                }
                rings = poles.map((pole) => ({
                    nodes: Array.from({ length: POLE_NODES }, (unused, index) =>
                        TrimmedRegions.#poleNode(pole, start + (along * index) / POLE_NODES)
                    ),
                    turns
                }))
            } else if (across) {
                const value = TrimmedRegions.#findGap(holes, 1 - axis, across, this.#chart.limits[1 - axis][0])
                if (value === null) {
                    continue
                }
                const nodes = this.#sampleRing(axis, start, along, value)
                rings = [{ nodes, turns }, TrimmedRegions.#translate({ nodes, turns }, 1 - axis, across)]
            }
            if (rings) {
                const [lower, upper] = axis === 0 ? rings : rings.toReversed()
                return { axis, band: { lower, upper: ParameterLoops.reverse(upper) }, holes }
            }
        }
        return this.#chart.periods.every(Boolean) ? this.#threadBand(holes) : null
    }

    /**
     * Opens a surface that closes in both directions along a ring through some of its holes.
     * @param {import('./types.mjs').ParameterLoop[]} holes Holes that leave no straight ring free.
     * @returns {{axis: 0, band: {lower: import('./types.mjs').ParameterLoop, upper: import('./types.mjs').ParameterLoop}, holes:
     *     import('./types.mjs').ParameterLoop[]}|null} Band between both sides of the ring and the remaining holes, or null when no ring
     *     was found.
     */
    #threadBand(holes) {
        const [around, across] = this.#chart.periods
        const stops = new HoleRoute(holes, 0, this.#chart.periods).encircle()
        if (!stops) {
            return null
        }
        const [first, last] = [stops[0], stops.at(-1)]
        const start = TrimmedRegions.#stopNode(first, first.leave).uv
        const end = TrimmedRegions.#stopNode(last, last.enter).uv
        const { forward, backward } = this.#traceCut(stops, start, end)
        // The ring ends at its first hole, one period further. This hole closes both sides.
        const [second, previous] = [stops[1], stops.at(-2)]
        const sides = TrimmedRegions.#divideOutline(
            { ...first, enter: last.enter },
            { from: TrimmedRegions.#stopNode(previous, previous.leave).uv, to: end },
            { from: start, to: TrimmedRegions.#stopNode(second, second.enter).uv }
        )
        const lower = { nodes: [...sides.forward, ...forward], turns: [1, 0] }
        const upper = {
            nodes: [...sides.backward, ...backward.map((node) => TrimmedRegions.#translateNode(node, 0, -around))],
            turns: [-1, 0]
        }
        return {
            axis: 0,
            band: { lower, upper: TrimmedRegions.#translate(upper, 1, across) },
            holes: holes.filter((hole) => !stops.some(({ loop }) => loop === hole))
        }
    }

    /**
     * Cuts a band open along a seam that crosses no wire.
     * @param {{lower: import('./types.mjs').ParameterLoop, upper: import('./types.mjs').ParameterLoop}} band Rings with the band
     *     between them.
     * @param {import('./types.mjs').ParameterLoop[]} holes Closed loops inside the band.
     * @param {0|1} axis Parameter in which the rings run.
     * @returns {import('./types.mjs').TrimmedRegion|null} Region between both sides of the seam, or null when there is no free seam.
     */
    #cutBand({ lower, upper }, holes, axis) {
        this.#chart.enter([...lower.nodes, ...upper.nodes].map((node) => node.uv))
        const { periods } = this.#chart
        const period = periods[axis]
        const stops =
            this.#findSeam(lower, upper, holes, axis) ??
            new HoleRoute([lower, upper, ...holes], 1 - axis, periods).connect(lower, upper, axis === 0 ? 1 : -1)
        if (!stops) {
            return null
        }
        const [first, last] = [stops[0], stops.at(-1)]
        const lowerSide = TrimmedRegions.#openRing(lower, first.leave, axis, period, first.shift[axis])
        const upperSide = TrimmedRegions.#openRing(upper, last.enter, axis, period, last.shift[axis] + period)
        const { forward, backward } = this.#traceCut(stops, lowerSide[0].uv, upperSide.at(-1).uv)
        const outer = [...lowerSide, ...forward.map((node) => TrimmedRegions.#translateNode(node, axis, period)), ...upperSide, ...backward]
        return this.#placeHoles(
            outer,
            holes.filter((hole) => !stops.some(({ loop }) => loop === hole))
        )
    }

    /**
     * Lists the nodes on both sides of a cut.
     * @param {import('./types.mjs').CutStop[]} stops Outlines in the order in which the cut meets them.
     * @param {number[]} start Parameters at which the cut leaves the first outline.
     * @param {number[]} end Parameters at which it arrives at the last one.
     * @returns {{forward: import('./types.mjs').ChartNode[], backward: import('./types.mjs').ChartNode[]}} Nodes between the first and
     *     the last outline in both directions, each with the material on its left. The holes between them are divided.
     */
    #traceCut(stops, start, end) {
        const links = stops.slice(1).map((stop, index) => ({
            from: index === 0 ? start : TrimmedRegions.#stopNode(stops[index], stops[index].leave).uv,
            to: index === stops.length - 2 ? end : TrimmedRegions.#stopNode(stop, stop.enter).uv
        }))
        const forward = []
        const backward = []
        for (const [index, link] of links.entries()) {
            const nodes = this.#sampleLine(this.#chart.locate(link.from), this.#chart.locate(link.to))
            forward.push(nodes)
            backward.push(nodes.toReversed())
            if (index < links.length - 1) {
                const sides = TrimmedRegions.#divideOutline(stops[index + 1], link, links[index + 1])
                forward.push(sides.forward)
                backward.push(sides.backward)
            }
        }
        return { forward: forward.flat(), backward: backward.reverse().flat() }
    }

    /**
     * Divides the outline of a hole between the two sides of a cut.
     * @param {import('./types.mjs').CutStop} stop Hole with the nodes at which the cut arrives and leaves.
     * @param {{from: number[], to: number[]}} arrival Part of the cut before the hole.
     * @param {{from: number[], to: number[]}} departure Part of the cut behind the hole.
     * @returns {{forward: import('./types.mjs').ChartNode[], backward: import('./types.mjs').ChartNode[]}} Nodes from the arrival to
     *     the departure and from there back to the arrival. Both follow the direction of the outline, which has the material on its left.
     */
    static #divideOutline(stop, arrival, departure) {
        const { nodes } = stop.loop
        let steps = (stop.leave - stop.enter + nodes.length) % nodes.length
        if (steps === 0) {
            // The cut only touches the hole. The whole outline belongs to the side on which the hole lies.
            const [node, next] = [nodes[stop.enter].uv, nodes[(stop.enter + 1) % nodes.length].uv]
            const zero = Math.atan2(next[1] - node[1], next[0] - node[0])
            /**
             * Measures a direction against the outline.
             * @param {number[]} from Start of the direction.
             * @param {number[]} to End of the direction.
             * @returns {number} Counterclockwise angle from the next side of the outline, from 0 to a full turn.
             */
            const turn = (from, to) => (Math.atan2(to[1] - from[1], to[0] - from[0]) - zero + 4 * Math.PI) % (2 * Math.PI)
            steps = turn(arrival.to, arrival.from) < turn(departure.from, departure.to) ? nodes.length : 0
        }
        /**
         * Lists a part of the outline.
         * @param {number} first Index of its first node.
         * @param {number} length Number of sides.
         * @returns {import('./types.mjs').ChartNode[]} Nodes including both ends.
         */
        const list = (first, length) =>
            Array.from({ length: length + 1 }, (unused, step) => TrimmedRegions.#stopNode(stop, (first + step) % nodes.length))
        return { forward: list(stop.enter, steps), backward: list(stop.leave, nodes.length - steps) }
    }

    /**
     * Returns a node of an outline at the place where a cut meets it.
     * @param {import('./types.mjs').CutStop} stop Outline with its translation.
     * @param {number} index Index of the node.
     * @returns {import('./types.mjs').ChartNode} Moved copy.
     */
    static #stopNode({ loop, shift }, index) {
        const node = loop.nodes[index]
        return { ...node, uv: node.uv.map((value, axis) => value + shift[axis]) }
    }

    /**
     * Moves the holes by whole periods into the outer polygon.
     * @param {import('./types.mjs').ChartNode[]} outer Outer polygon in any direction.
     * @param {import('./types.mjs').ParameterLoop[]} loops Hole loops in any period.
     * @returns {import('./types.mjs').TrimmedRegion|null} Region, or null when the polygon has no area or a loop lies outside of it.
     */
    #placeHoles(outer, loops) {
        const polygon = outer.map((node) => node.uv)
        this.#chart.enter(polygon)
        const direction = PlanarGeometry.resolveDirection(polygon)
        if (direction === 0) {
            return null
        }
        const holes = []
        for (const { nodes } of loops) {
            const uvs = nodes.map((node) => node.uv)
            const shift = MultiwireFrontier.resolveHolePlacement(uvs, polygon, this.#chart.periods)
            if (!shift) {
                return null
            }
            const placed = nodes.map((node) => ({ ...node, uv: node.uv.map((value, axis) => value + shift[axis]) }))
            holes.push(PlanarGeometry.signedArea2D(uvs) > 0 ? placed.toReversed() : placed)
        }
        return { outer: direction < 0 ? outer.toReversed() : outer, holes }
    }

    /**
     * Finds the straightest seam between two rings that touches no other part of the wires.
     * @param {import('./types.mjs').ParameterLoop} lower Ring that runs forward.
     * @param {import('./types.mjs').ParameterLoop} upper Ring that runs backward.
     * @param {import('./types.mjs').ParameterLoop[]} holes Loops between the rings.
     * @param {0|1} axis Parameter in which the rings run.
     * @returns {import('./types.mjs').CutStop[]|null} Both rings with the ends of the seam, or null when every tested seam is blocked.
     */
    #findSeam(lower, upper, holes, axis) {
        const period = this.#chart.periods[axis]
        const scale = this.#chart.measureScale(
            lower.nodes.filter((node, index) => index % Math.ceil(lower.nodes.length / 8) === 0).map((node) => node.uv)
        )
        const target = {
            nodes: upper.nodes,
            order: new PeriodicOrder(
                upper.nodes.map(({ uv }) => uv[axis]),
                period
            ),
            range: TrimmedRegions.#rangeOf([upper], 1 - axis)
        }
        const candidates = lower.nodes.flatMap((node, start) =>
            TrimmedRegions.#nearestNodes(node, target, axis, period, scale).map((entry) => ({ start, ...entry }))
        )
        // A seam deviates by at most half a period from its start along the rings, and it ends at the other ring.
        const reach = [0, 1].map((index) => {
            const [low, high] = TrimmedRegions.#rangeOf(index === axis ? [lower] : [lower, upper], index)
            return index === axis ? [low - period, high + period] : [low, high]
        })
        const sides = TrimmedRegions.#sortSides(
            [lower, upper, ...holes].flatMap((loop) => this.#periodicSegments(loop, axis, reach)),
            axis
        )
        const seam = candidates
            .sort((first, second) => first.cost - second.cost)
            .find(({ start, end, shift }) => {
                const first = lower.nodes[start].uv
                const last = TrimmedRegions.#translateNode(upper.nodes[end], axis, shift).uv
                return !TrimmedRegions.#isBlockedByAny(first, last, sides, axis)
            })
        if (!seam) {
            return null
        }
        const shift = axis === 0 ? [seam.shift, 0] : [0, seam.shift]
        return [
            { loop: lower, enter: seam.start, leave: seam.start, shift: [0, 0] },
            { loop: upper, enter: seam.end, leave: seam.end, shift }
        ]
    }

    /**
     * Finds the nodes of the opposite ring to which the straightest seams lead.
     * @param {import('./types.mjs').ChartNode} node Start of the seams.
     * @param {{nodes: import('./types.mjs').ChartNode[], order: PeriodicOrder, range: number[]}} target Nodes of the opposite ring, their
     *     order along it and its range across.
     * @param {0|1} axis Parameter in which the rings run.
     * @param {number} period Period of this parameter.
     * @param {number[]} scale Length of one parameter unit on the surface.
     * @returns {{end: number, shift: number, cost: number}[]} Best nodes with their translation, in ascending order of cost.
     */
    static #nearestNodes(node, { nodes, order, range }, axis, period, scale) {
        const [along, across] = [node.uv[axis], node.uv[1 - axis]]
        // Every seam has to cross the gap between the node and the range of the ring.
        const gap = Math.max(range[0] - across, across - range[1], 0) * scale[1 - axis]
        const best = []
        for (const { index: end, distance } of order.listClosest(along)) {
            // The distance is rounded in another way than the cost.
            const leastCost = SLANT_COST * (distance - SHIFT_TOLERANCE * period) * scale[axis] + gap
            if (best.length === SEAM_CANDIDATES_PER_NODE && leastCost > best.at(-1).cost) {
                break
            }
            const { uv } = nodes[end]
            const shift = Math.round((along - uv[axis]) / period) * period
            const cost = SLANT_COST * (Math.abs(uv[axis] + shift - along) * scale[axis]) + Math.abs(uv[1 - axis] - across) * scale[1 - axis]
            best.push({ end, shift, cost })
            best.sort((first, second) => first.cost - second.cost || first.end - second.end)
            best.length = Math.min(best.length, SEAM_CANDIDATES_PER_NODE)
        }
        return best
    }

    /**
     * Lists the sides of a loop in all periods in which a seam can meet them. A file can state a loop any number of periods away.
     * @param {import('./types.mjs').ParameterLoop} loop Ring or closed loop.
     * @param {0|1} axis Parameter in which the rings run.
     * @param {number[][]} reach Lowest and highest U and V of all seams.
     * @returns {number[][][]} Start and end parameters of every side.
     */
    #periodicSegments({ nodes, turns }, axis, reach) {
        const { periods } = this.#chart
        const closing = { uv: nodes[0].uv.map((value, index) => value + turns[index] * (periods[index] ?? 0)) }
        const path = [...nodes, closing]
        const isRing = turns.some(Boolean)
        const [shiftsU, shiftsV] = reach.map(([first, last], index) => {
            const period = periods[index]
            // The rings bound the band only where they are.
            if (!period || (isRing && index !== axis)) {
                return [0]
            }
            const [low, high] = TrimmedRegions.#rangeOf([{ nodes: path }], index)
            // A loop that only touches this range counts, also after rounding.
            const turn = Math.ceil((first - high) / period - SHIFT_TOLERANCE)
            const count = Math.floor((last - low) / period + SHIFT_TOLERANCE) - turn + 1
            return Array.from({ length: Math.max(count, 0) }, (unused, step) => (turn + step) * period)
        })
        const segments = []
        for (const shiftU of shiftsU) {
            for (const shiftV of shiftsV) {
                const shifted = path.map(({ uv }) => [uv[0] + shiftU, uv[1] + shiftV])
                for (let index = 1; index < shifted.length; index += 1) {
                    segments.push([shifted[index - 1], shifted[index]])
                }
            }
        }
        return segments
    }

    /**
     * Measures the range of loops in one parameter.
     * @param {{nodes: {uv: number[]}[]}[]} loops Rings or closed loops.
     * @param {0|1} axis Parameter.
     * @returns {number[]} Lowest and highest value.
     */
    static #rangeOf(loops, axis) {
        const values = loops.flatMap(({ nodes }) => nodes.map(({ uv }) => uv[axis]))
        return [LongLists.minimum(values), LongLists.maximum(values)]
    }

    /**
     * Sorts the sides of all wires by their position along the rings. A seam runs almost straight across, so few of them lie beside it.
     * @param {number[][][]} segments Start and end parameters of every side.
     * @param {0|1} axis Parameter in which the rings run.
     * @returns {import('./types.mjs').SeamObstacle[]} Sides in ascending order of their lowest value along the rings.
     */
    static #sortSides(segments, axis) {
        const sides = segments
            .map(([from, to]) => {
                const high = Math.max(from[axis], to[axis])
                return { from, to, low: Math.min(from[axis], to[axis]), high, reach: high }
            })
            .sort((first, second) => first.low - second.low)
        for (let index = 1; index < sides.length; index += 1) {
            sides[index].reach = Math.max(sides[index - 1].reach, sides[index].high)
        }
        return sides
    }

    /**
     * Divides a straight line of the parameter plane until its chords follow the surface.
     * @param {import('./types.mjs').SurfacePoint} from Start of the line.
     * @param {import('./types.mjs').SurfacePoint} to End of the line.
     * @param {number} [level=0] Number of divisions so far.
     * @returns {import('./types.mjs').ChartNode[]} Nodes between both ends.
     */
    #sampleLine(from, to, level = 0) {
        const middle = level < MAX_LINE_LEVEL ? this.#chart.findMissingNode(from, to, this.#limits) : null
        if (!middle) {
            return []
        }
        const node = { position: middle.position, uv: middle.uv }
        return [...this.#sampleLine(from, middle, level + 1), node, ...this.#sampleLine(middle, to, level + 1)]
    }

    /**
     * Divides a full parameter line around the surface.
     * @param {0|1} axis Parameter in which the line runs.
     * @param {number} start First value of this parameter.
     * @param {number} period Length of the line in the parameter plane.
     * @param {number} value Constant value of the other parameter.
     * @returns {import('./types.mjs').ChartNode[]} Nodes without the repeated end.
     */
    #sampleRing(axis, start, period, value) {
        const corners = Array.from({ length: 5 }, (unused, index) => {
            const uv = [value, value]
            uv[axis] = start + (period * index) / 4
            return this.#chart.locate(uv)
        })
        return corners
            .slice(0, -1)
            .flatMap((corner, index) => [{ position: corner.position, uv: corner.uv }, ...this.#sampleLine(corner, corners[index + 1])])
    }

    /**
     * Lists the nodes of a ring from one node around the surface to the same node in the next period.
     * @param {import('./types.mjs').ParameterLoop} ring Ring in its own direction.
     * @param {number} start Index of the first node.
     * @param {0|1} axis Parameter in which the ring runs.
     * @param {number} period Period of this parameter.
     * @param {number} shift Translation of all nodes in this parameter.
     * @returns {import('./types.mjs').ChartNode[]} Nodes including the repeated end.
     */
    static #openRing({ nodes, turns }, start, axis, period, shift) {
        return Array.from({ length: nodes.length + 1 }, (unused, step) => {
            const index = start + step
            const wraps = Math.floor(index / nodes.length)
            return TrimmedRegions.#translateNode(nodes[index % nodes.length], axis, shift + wraps * turns[axis] * period)
        })
    }

    /**
     * Tests whether any side of the wires prevents a seam. Only a side that overlaps the seam along the rings can do that.
     * @param {number[]} start Start of the seam.
     * @param {number[]} end End of the seam.
     * @param {import('./types.mjs').SeamObstacle[]} sides Sorted sides of all wires.
     * @param {0|1} axis Parameter in which the rings run.
     * @returns {boolean} Whether a side crosses the seam or touches it between its ends.
     */
    static #isBlockedByAny(start, end, sides, axis) {
        // A side that ends this close to the seam still touches it. Twice the tolerance leaves room for rounding.
        const margin = 2 * SeamGeometry.RELATIVE_TOLERANCE * Math.hypot(end[0] - start[0], end[1] - start[1])
        const low = Math.min(start[axis], end[axis]) - margin
        const high = Math.max(start[axis], end[axis]) + margin
        // No side before the first one that reaches this far can overlap the seam.
        let [index, limit] = [0, sides.length]
        while (index < limit) {
            const middle = (index + limit) >> 1
            if (sides[middle].reach < low) {
                index = middle + 1
            } else {
                limit = middle
            }
        }
        for (; index < sides.length && sides[index].low <= high; index += 1) {
            const side = sides[index]
            if (side.high >= low && TrimmedRegions.#isBlocked(start, end, side.from, side.to)) {
                return true
            }
        }
        return false
    }

    /**
     * Tests whether a side of a wire prevents a seam.
     * @param {number[]} start Start of the seam.
     * @param {number[]} end End of the seam.
     * @param {number[]} from Start of the side.
     * @param {number[]} to End of the side.
     * @returns {boolean} Whether the side crosses the seam or touches it between its ends.
     */
    static #isBlocked(start, end, from, to) {
        const seam = [end[0] - start[0], end[1] - start[1]]
        const side = [to[0] - from[0], to[1] - from[1]]
        for (const point of [from, to]) {
            if (SeamGeometry.across(start, seam, point) === 0) {
                const position =
                    ((point[0] - start[0]) * seam[0] + (point[1] - start[1]) * seam[1]) / (seam[0] * seam[0] + seam[1] * seam[1])
                if (position > SeamGeometry.RELATIVE_TOLERANCE && position < 1 - SeamGeometry.RELATIVE_TOLERANCE) {
                    return true
                }
            }
        }
        return (
            SeamGeometry.across(start, seam, from) * SeamGeometry.across(start, seam, to) < 0 &&
            SeamGeometry.across(from, side, start) * SeamGeometry.across(from, side, end) < 0
        )
    }

    /**
     * Finds a parameter value that lies in none of the loops.
     * @param {import('./types.mjs').ParameterLoop[]} loops Closed loops in any period.
     * @param {0|1} axis Parameter to search.
     * @param {number} period Its period.
     * @param {number} start First value of the natural period.
     * @returns {number|null} Middle of the widest gap, or null when the loops cover the whole period.
     */
    static #findGap(loops, axis, period, start) {
        const ranges = loops
            .map(({ nodes }) => {
                const values = nodes.map((node) => node.uv[axis])
                const low = LongLists.minimum(values)
                const first = low - Math.floor((low - start) / period) * period
                return [first, first + LongLists.maximum(values) - low]
            })
            .sort((first, second) => first[0] - second[0])
        if (ranges.length === 0) {
            return start
        }
        let best = null
        let covered = LongLists.maximum(ranges.map((range) => range[1])) - period
        for (const [low, high] of ranges) {
            if (low > covered && (!best || low - covered > best.width)) {
                best = { width: low - covered, value: 0.5 * (low + covered) }
            }
            covered = Math.max(covered, high)
        }
        return best?.value ?? null
    }

    /**
     * Returns the mean position of a ring across its direction.
     * @param {import('./types.mjs').ParameterLoop} ring Ring.
     * @param {0|1} axis Parameter in which it runs.
     * @returns {number} Mean value of the other parameter, with the sign that makes the left side of a forward ring positive.
     */
    static #meanAcross({ nodes }, axis) {
        const mean = nodes.reduce((sum, node) => sum + node.uv[1 - axis], 0) / nodes.length
        return axis === 0 ? mean : -mean
    }

    /**
     * Turns the holes that a file states in the wrong direction.
     * @param {import('./types.mjs').ParameterLoop[]} loops Closed loops around holes.
     * @returns {import('./types.mjs').ParameterLoop[]} Loops that all run clockwise, with the material on their left.
     */
    static #directHoles(loops) {
        return loops.map((loop) => (PlanarGeometry.signedArea2D(loop.nodes.map(({ uv }) => uv)) > 0 ? ParameterLoops.reverse(loop) : loop))
    }

    /**
     * Gives a ring the wanted direction.
     * @param {import('./types.mjs').ParameterLoop} ring Ring.
     * @param {0|1} axis Parameter in which it runs.
     * @param {number} direction 1 for forward and -1 for backward.
     * @returns {import('./types.mjs').ParameterLoop} The same ring or its reversed copy.
     */
    static #direct(ring, axis, direction) {
        return ring.turns[axis] === direction ? ring : ParameterLoops.reverse(ring)
    }

    /**
     * Moves a loop in the parameter plane.
     * @param {import('./types.mjs').ParameterLoop} loop Loop.
     * @param {0|1} axis Parameter to change.
     * @param {number} shift Translation, a whole number of periods.
     * @returns {import('./types.mjs').ParameterLoop} Moved copy.
     */
    static #translate({ nodes, turns }, axis, shift) {
        return { nodes: nodes.map((node) => TrimmedRegions.#translateNode(node, axis, shift)), turns }
    }

    /**
     * Moves a node in the parameter plane. Its place on the surface stays the same.
     * @param {import('./types.mjs').ChartNode} node Node.
     * @param {0|1} axis Parameter to change.
     * @param {number} shift Translation, a whole number of periods, or any distance along a collapsed line.
     * @returns {import('./types.mjs').ChartNode} Moved copy.
     */
    static #translateNode(node, axis, shift) {
        return { ...node, uv: node.uv.map((value, index) => (index === axis ? value + shift : value)) }
    }

    /**
     * Creates a node on a collapsed parameter line.
     * @param {import('./types.mjs').SurfacePole} pole Collapsed line.
     * @param {number} along Position along the line.
     * @returns {import('./types.mjs').ChartNode} Node at the position of the pole.
     */
    static #poleNode(pole, along) {
        const uv = [along, along]
        uv[pole.axis] = pole.value
        return { position: pole.position, uv, pole: true }
    }
}
