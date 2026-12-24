import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { MultiwireFrontier } from '../triangulation/frontier.mjs'
import { ParameterLoops } from './boundary-check.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

const MAX_LINE_LEVEL = 11
const RELATIVE_AREA_TOLERANCE = 1e-9
const POLE_NODES = 24
const SEAM_CANDIDATES_PER_NODE = 3
const RELATIVE_SEAM_TOLERANCE = 1e-9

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

    /**
     * Prepares the assembly for one surface.
     * @param {import('./surface-chart.mjs').SurfaceChart} chart Parameter plane of the surface.
     * @param {import('./types.mjs').RefinementLimits} limits Limits for the subdivision of seams.
     */
    constructor(chart, limits) {
        this.#chart = chart
        this.#limits = limits
    }

    /**
     * Combines all wires of a face.
     * @param {import('./types.mjs').ParameterLoop[]} loops Unrolled wires with the material on their left.
     * @returns {import('./types.mjs').TrimmedRegion|null} Region with its holes, or null when the wires do not bound exactly one.
     */
    assemble(loops) {
        const rings = loops.filter((loop) => loop.turns.some(Boolean))
        const holes = loops.filter((loop) => !rings.includes(loop))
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
     * Handles a face whose wires all close in the parameter plane.
     * @param {import('./types.mjs').ParameterLoop[]} loops Closed loops.
     * @returns {import('./types.mjs').TrimmedRegion|null} Region of the largest loop, or of the whole surface when all loops are holes.
     */
    #encloseHoles(loops) {
        const polygons = loops.map((loop) => loop.nodes.map((node) => node.uv))
        const outerIndex = MultiwireFrontier.selectOuterWire(polygons)
        if (loops.length === 0 || PlanarGeometry.signedArea2D(polygons[outerIndex]) < 0) {
            // On a doubled surface, a loop that looks like a hole encloses the face from the other side.
            const mirrored = loops.length > 0 && this.#chart.isDoubled ? this.#encloseHoles(this.#mirror(loops)) : null
            if (mirrored) {
                return mirrored
            }
            const natural = this.#naturalBand(TrimmedRegions.#directHoles(loops))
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
     * Moves loops to the other side of a doubled surface.
     * @param {import('./types.mjs').ParameterLoop[]} loops Closed loops.
     * @returns {import('./types.mjs').ParameterLoop[]} Loops with the same positions and the opposite direction in the parameter plane.
     */
    #mirror(loops) {
        return loops.map(({ nodes, turns }) => ({ nodes: nodes.map((node) => ({ ...node, uv: this.#chart.mirror(node.uv) })), turns }))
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
        const poles = this.#chart.poles
            .filter((pole) => pole.axis === 1 - axis)
            .map((pole) => ({ pole, distance: (axis === 0 ? pole.value : -pole.value) - mean }))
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
        const upper = { nodes: [...sides.backward, ...backward.map((node) => TrimmedRegions.#translateNode(node, 0, -around))], turns: [-1, 0] }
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
        const extents = [0, 1].map((axis) => LongLists.maximum(polygon.map((uv) => uv[axis])) - LongLists.minimum(polygon.map((uv) => uv[axis])))
        // A wire that returns on its own way bounds nothing.
        if (Math.abs(PlanarGeometry.signedArea2D(polygon)) <= RELATIVE_AREA_TOLERANCE * extents[0] * extents[1]) {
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
        return { outer: PlanarGeometry.signedArea2D(polygon) < 0 ? outer.toReversed() : outer, holes }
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
        const candidates = lower.nodes.flatMap((node, start) =>
            TrimmedRegions.#nearestNodes(node, upper.nodes, axis, period, scale).map((entry) => ({ start, ...entry }))
        )
        const sides = TrimmedRegions.#sortSides(
            [lower, upper, ...holes].flatMap((loop) => this.#periodicSegments(loop, axis)),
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
     * @param {import('./types.mjs').ChartNode[]} nodes Nodes of the opposite ring.
     * @param {0|1} axis Parameter in which the rings run.
     * @param {number} period Period of this parameter.
     * @param {number[]} scale Length of one parameter unit on the surface.
     * @returns {{end: number, shift: number, cost: number}[]} Best nodes with their translation, in ascending order of cost.
     */
    static #nearestNodes(node, nodes, axis, period, scale) {
        const best = []
        for (const [end, { uv }] of nodes.entries()) {
            const shift = Math.round((node.uv[axis] - uv[axis]) / period) * period
            const along = Math.abs(uv[axis] + shift - node.uv[axis]) * scale[axis]
            // A seam along a parameter line needs the fewest nodes, so a short detour across is better than a slanted seam.
            const cost = 10 * along + Math.abs(uv[1 - axis] - node.uv[1 - axis]) * scale[1 - axis]
            if (best.length < SEAM_CANDIDATES_PER_NODE || cost < best.at(-1).cost) {
                best.push({ end, shift, cost })
                best.sort((first, second) => first.cost - second.cost)
                best.length = Math.min(best.length, SEAM_CANDIDATES_PER_NODE)
            }
        }
        return best
    }

    /**
     * Lists the sides of a loop in all periods in which a seam can meet them.
     * @param {import('./types.mjs').ParameterLoop} loop Ring or closed loop.
     * @param {0|1} axis Parameter in which the rings run.
     * @returns {number[][][]} Start and end parameters of every side.
     */
    #periodicSegments({ nodes, turns }, axis) {
        const [along, across] = [this.#chart.periods[axis], this.#chart.periods[1 - axis]]
        const closing = nodes[0].uv.map((value, index) => value + turns[index] * (this.#chart.periods[index] ?? 0))
        const uvs = [...nodes.map((node) => node.uv), closing]
        const isRing = turns.some(Boolean)
        const segments = []
        for (const shiftAlong of [-2 * along, -along, 0, along, 2 * along]) {
            for (const shiftAcross of across && !isRing ? [-across, 0, across] : [0]) {
                const shifted = uvs.map((uv) => uv.map((value, index) => value + (index === axis ? shiftAlong : shiftAcross)))
                for (let index = 1; index < shifted.length; index += 1) {
                    segments.push([shifted[index - 1], shifted[index]])
                }
            }
        }
        return segments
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
        const margin = 2 * RELATIVE_SEAM_TOLERANCE * Math.hypot(end[0] - start[0], end[1] - start[1])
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
                if (position > RELATIVE_SEAM_TOLERANCE && position < 1 - RELATIVE_SEAM_TOLERANCE) {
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
     * @param {number} shift Translation, a whole number of periods.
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

/** Compares points of the parameter plane with straight lines. */
class SeamGeometry {
    /**
     * Returns the position of a point across a line.
     * @param {number[]} origin Point on the line.
     * @param {number[]} direction Direction of the line.
     * @param {number[]} point Point to test.
     * @returns {number} Positive on the left, negative on the right and zero on the line.
     */
    static across(origin, direction, point) {
        const [x, y] = [point[0] - origin[0], point[1] - origin[1]]
        const value = direction[0] * y - direction[1] * x
        const length = Math.hypot(...direction)
        return Math.abs(value) <= RELATIVE_SEAM_TOLERANCE * length * Math.max(length, Math.hypot(x, y)) ? 0 : value
    }

    /**
     * Returns the vector between two points.
     * @param {number[]} from Start.
     * @param {number[]} to End.
     * @returns {number[]} Difference in U and V.
     */
    static direction(from, to) {
        return [to[0] - from[0], to[1] - from[1]]
    }
}

/**
 * Leads a cut from hole to hole where no straight one is free.
 *
 * A parameter line crosses some of the holes and is free between them. Each free piece turns around its ends until it meets nodes, which
 * gives a way from node to node that crosses no outline. The holes on this way become part of the two sides of the cut.
 */
class HoleRoute {
    #loops
    #axis
    #periods
    #level
    /** @type {import('./types.mjs').RouteNode[]} Nodes near the crossed sides in all periods. */
    #nodes = []

    /**
     * Chooses the line. It keeps the largest distance from all nodes, so that rounding cannot change which sides it crosses.
     * @param {import('./types.mjs').ParameterLoop[]} loops Rings and holes of the face, each with the material on its left.
     * @param {0|1} axis Parameter that changes along the line.
     * @param {(number|null)[]} periods Periods in U and V. The parameter that is constant on the line has one.
     */
    constructor(loops, axis, periods) {
        this.#loops = loops
        this.#axis = axis
        this.#periods = periods
        const period = periods[1 - axis]
        const values = loops
            .flatMap(({ nodes }) => nodes.map(({ uv }) => uv[1 - axis] - Math.floor(uv[1 - axis] / period) * period))
            .sort((first, second) => first - second)
        let [low, width] = [values.at(-1), values[0] + period - values.at(-1)]
        for (let index = 1; index < values.length; index += 1) {
            if (values[index] - values[index - 1] > width) {
                low = values[index - 1]
                width = values[index] - low
            }
        }
        this.#level = low + 0.5 * width
    }

    /**
     * Leads a cut from one ring to another.
     * @param {import('./types.mjs').ParameterLoop} lower Ring at which the cut starts.
     * @param {import('./types.mjs').ParameterLoop} upper Ring at which it ends.
     * @param {1|-1} direction Whether the parameter along the line grows from the lower to the upper ring.
     * @returns {import('./types.mjs').CutStop[]|null} Both rings with the holes between them, or null when no part of the line runs from
     *     one ring to the other.
     */
    connect(lower, upper, direction) {
        const crossings = this.#listCrossings()
        const starts = crossings.filter(({ loop }) => loop === lower).map(({ position }) => direction * position)
        const start = starts.reduce((first, second) => Math.min(first, second), Infinity)
        const sorted = crossings
            .map((crossing) => (crossing.loop === lower || crossing.loop === upper ? crossing : this.#moveBehind(crossing, start, direction)))
            .sort((first, second) => direction * (first.position - second.position))
        // The rings can turn back to the line. The band lies between the first pair of different rings.
        const last = sorted.findIndex(({ loop }, index) => loop === upper && sorted[index - 1]?.loop !== upper && index > 0)
        const first = sorted.findLastIndex(({ loop }, index) => loop === lower && index < last)
        if (first < 0) {
            return null
        }
        const stops = []
        for (const { loop, index, shift } of this.#walk(sorted.slice(first, last + 1))) {
            const known = stops.findIndex((stop) => stop.loop === loop)
            if (known < 0) {
                stops.push({ loop, enter: index, leave: index, shift })
            } else {
                // The way comes back to this outline, so the detour is not needed. In another period, the way before it moves along.
                const step = shift.map((value, axis) => value - stops[known].shift[axis])
                stops.length = known + 1
                stops[known].leave = index
                for (const stop of stops) {
                    stop.shift = stop.shift.map((value, axis) => value + step[axis])
                }
            }
            if (loop === upper) {
                break
            }
        }
        return stops
    }

    /**
     * Leads a cut once around a surface that closes in both directions.
     * @returns {import('./types.mjs').CutStop[]|null} Holes on the way. The last one is the first one in the next period. Null when the
     *     way does not close after one turn.
     */
    encircle() {
        const crossings = this.#listCrossings()
        if (crossings.length === 0) {
            return null
        }
        const [{ loop: firstLoop }] = crossings
        const start = crossings
            .filter(({ loop }) => loop === firstLoop)
            .reduce((first, second) => (second.position < first.position ? second : first))
        const sorted = crossings
            .map((crossing) => (crossing.loop === firstLoop ? crossing : this.#moveBehind(crossing, start.position, 1)))
            .sort((first, second) => first.position - second.position)
        const period = this.#periods[this.#axis]
        const stops = []
        for (const { loop, index, shift } of this.#walk([...sorted, this.#move(start, period)])) {
            const known = stops.findIndex((stop) => stop.loop === loop)
            if (known < 0) {
                stops.push({ loop, enter: index, leave: index, shift })
                continue
            }
            const step = shift.map((value, axis) => value - stops[known].shift[axis])
            if (step[1 - this.#axis] === 0 && Math.abs(step[this.#axis] - period) < 0.5 * period) {
                return [...stops.slice(known), { loop, enter: index, leave: index, shift }]
            }
            if (step.some((value) => Math.abs(value) > 0)) {
                return null
            }
            stops.length = known + 1
            stops[known].leave = index
        }
        return null
    }

    /**
     * Finds all places where the line crosses the outlines.
     * @returns {import('./types.mjs').RouteCrossing[]} Crossings in the order of the outlines and their sides.
     */
    #listCrossings() {
        const [along, across] = [this.#axis, 1 - this.#axis]
        const period = this.#periods[across]
        const crossings = []
        for (const loop of this.#loops) {
            for (let side = 0; side < loop.nodes.length; side += 1) {
                const [from, to] = [side, side + 1].map((index) => this.#locate(loop, index, [0, 0]).uv)
                const [low, high] = [Math.min(from[across], to[across]), Math.max(from[across], to[across])]
                for (let turn = Math.ceil((this.#level - high) / period); low + turn * period < this.#level; turn += 1) {
                    const shift = [0, 0]
                    shift[across] = turn * period
                    const share = (this.#level - shift[across] - from[across]) / (to[across] - from[across])
                    crossings.push({ loop, side, shift, position: from[along] + share * (to[along] - from[along]) })
                }
            }
        }
        return crossings
    }

    /**
     * Moves a crossing by whole periods along the line until it lies behind its start.
     * @param {import('./types.mjs').RouteCrossing} crossing Crossing of a hole.
     * @param {number} start Position of the start, multiplied by the direction.
     * @param {1|-1} direction Direction of the way along the line.
     * @returns {import('./types.mjs').RouteCrossing} Crossing in the first period behind the start.
     */
    #moveBehind(crossing, start, direction) {
        const period = this.#periods[this.#axis]
        if (!period) {
            return crossing
        }
        return this.#move(crossing, -direction * Math.floor((direction * crossing.position - start) / period) * period)
    }

    /**
     * Moves a crossing along the line.
     * @param {import('./types.mjs').RouteCrossing} crossing Crossing to move.
     * @param {number} distance Whole number of periods.
     * @returns {import('./types.mjs').RouteCrossing} Moved copy.
     */
    #move(crossing, distance) {
        const shift = crossing.shift.slice()
        shift[this.#axis] += distance
        return { ...crossing, shift, position: crossing.position + distance }
    }

    /**
     * Leads a way from node to node along the free pieces of the line.
     * @param {import('./types.mjs').RouteCrossing[]} crossings Crossings between the first and the last outline of the way.
     * @returns {import('./types.mjs').RouteNode[]} Nodes on the way. No side lies between two successive ones, unless both belong to the
     *     same outline.
     */
    #walk(crossings) {
        this.#collectNodes(crossings)
        const nodes = []
        let index = 0
        while (index < crossings.length - 1) {
            const { loop, shift } = crossings[index]
            // An outline can cross the line several times. The way continues behind it.
            const last = crossings.findLastIndex((other) => other.loop === loop && other.shift.every((value, axis) => value === shift[axis]))
            if (last < crossings.length - 1) {
                nodes.push(...this.#link(crossings[last], crossings[last + 1]))
            }
            index = last + 1
        }
        return nodes
    }

    /**
     * Connects two outlines beside a free piece of the line.
     * @param {import('./types.mjs').RouteCrossing} departure Crossing at the start of the piece.
     * @param {import('./types.mjs').RouteCrossing} arrival Crossing at its end.
     * @returns {import('./types.mjs').RouteNode[]} Nodes from the first to the second outline. Others can lie between them.
     */
    #link(departure, arrival) {
        const [start, end] = [departure, arrival].map(({ position }) => (this.#axis === 0 ? [position, this.#level] : [this.#level, position]))
        const [from, to] = [departure, arrival].map((crossing) => this.#nearestEnd(crossing))
        const middle = this.#turn(start, end, to)
        return [...this.#approach(middle, start, from).toReversed(), ...this.#approach(middle, end, to).slice(1)]
    }

    /**
     * Walks to the end of a side that is visible in one point.
     * @param {import('./types.mjs').RouteNode} start First node.
     * @param {number[]} meeting Point of the side that is visible from this node.
     * @param {import('./types.mjs').RouteNode} end End of the side.
     * @returns {import('./types.mjs').RouteNode[]} Nodes from the start to the end. The next one is always visible.
     */
    #approach(start, meeting, end) {
        const nodes = [start]
        while (nodes.at(-1) !== end && nodes.length <= this.#nodes.length) {
            nodes.push(this.#turn(nodes.at(-1).uv, meeting, end))
        }
        return nodes
    }

    /**
     * Turns a free line around its start until it meets a node.
     * @param {number[]} start Fixed end of the line.
     * @param {number[]} meeting Point at which the line meets a side.
     * @param {import('./types.mjs').RouteNode} end End of this side to which the line turns.
     * @returns {import('./types.mjs').RouteNode} First node that it meets, at the latest the end of the side.
     */
    #turn(start, meeting, end) {
        const free = SeamGeometry.direction(start, meeting)
        const side = SeamGeometry.direction(meeting, end.uv)
        const sense = Math.sign(SeamGeometry.across(start, free, end.uv))
        let first = end
        let direction = SeamGeometry.direction(start, end.uv)
        for (const node of this.#nodes) {
            const { uv } = node
            if (sense * SeamGeometry.across(start, free, uv) <= 0 || sense * SeamGeometry.across(meeting, side, uv) <= 0) {
                continue
            }
            const order = sense * SeamGeometry.across(start, direction, uv)
            const other = SeamGeometry.direction(start, uv)
            if (order < 0 || (order === 0 && Math.hypot(...other) < Math.hypot(...direction))) {
                first = node
                direction = other
            }
        }
        return first
    }

    /**
     * Collects the nodes that can lie in the way.
     * @param {import('./types.mjs').RouteCrossing[]} crossings Crossings on the way. The ends of their sides enclose the whole search.
     * @returns {void}
     */
    #collectNodes(crossings) {
        const ends = crossings.flatMap((crossing) => this.#listEnds(crossing).map(({ uv }) => uv))
        const [lowest, highest] = [Math.min, Math.max].map((select) =>
            [0, 1].map((axis) => ends.map((uv) => uv[axis]).reduce((first, second) => select(first, second)))
        )
        this.#nodes = this.#loops.flatMap((loop) => {
            // The rings bound the band only where they are. Their copies along the line belong to no part of the face.
            const isRing = loop.turns.some(Boolean)
            return loop.nodes.flatMap(({ uv }, index) => {
                const [shiftsU, shiftsV] = uv.map((value, axis) => {
                    const period = isRing && axis === this.#axis ? null : this.#periods[axis]
                    if (!period) {
                        return value >= lowest[axis] && value <= highest[axis] ? [0] : []
                    }
                    const first = Math.ceil((lowest[axis] - value) / period)
                    const count = Math.floor((highest[axis] - value) / period) - first + 1
                    return Array.from({ length: Math.max(count, 0) }, (unused, turn) => (first + turn) * period)
                })
                return shiftsU.flatMap((shiftU) => shiftsV.map((shiftV) => this.#locate(loop, index, [shiftU, shiftV])))
            })
        })
    }

    /**
     * Returns the end of a crossed side that is closer to the line.
     * @param {import('./types.mjs').RouteCrossing} crossing Crossing of the side.
     * @returns {import('./types.mjs').RouteNode} Start or end of the side.
     */
    #nearestEnd(crossing) {
        const across = 1 - this.#axis
        const [from, to] = this.#listEnds(crossing)
        return Math.abs(from.uv[across] - this.#level) <= Math.abs(to.uv[across] - this.#level) ? from : to
    }

    /**
     * Returns both ends of a crossed side.
     * @param {import('./types.mjs').RouteCrossing} crossing Crossing of the side.
     * @returns {import('./types.mjs').RouteNode[]} Start and end of the side.
     */
    #listEnds({ loop, side, shift }) {
        return [side, side + 1].map((index) => this.#locate(loop, index, shift))
    }

    /**
     * Describes a node of an outline in one of the periods.
     * @param {import('./types.mjs').ParameterLoop} loop Outline.
     * @param {number} index Index of the node. The number of nodes stands for the first node after the whole outline.
     * @param {number[]} shift Translation of the outline.
     * @returns {import('./types.mjs').RouteNode} Node with its translated parameters.
     */
    #locate(loop, index, shift) {
        const { nodes, turns } = loop
        const isClosing = index === nodes.length
        const total = isClosing ? shift.map((value, axis) => value + turns[axis] * (this.#periods[axis] ?? 0)) : shift
        const { uv } = nodes[isClosing ? 0 : index]
        return { loop, index: isClosing ? 0 : index, shift: total, uv: uv.map((value, axis) => value + total[axis]) }
    }
}
