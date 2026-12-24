import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { MultiwireFrontier } from '../triangulation/frontier.mjs'
import { ParameterLoops } from './boundary-check.mjs'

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
        return band && this.#cutBand(band, holes, axis)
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
            const natural = this.#naturalBand(loops)
            if (natural) {
                return this.#cutBand(natural.band, loops, natural.axis)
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
     * @returns {{axis: 0|1, band: {lower: import('./types.mjs').ParameterLoop, upper: import('./types.mjs').ParameterLoop}}|null} Band
     *     around the whole surface, or null for an open surface.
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
                return { axis, band: { lower, upper: ParameterLoops.reverse(upper) } }
            }
        }
        return null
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
        const period = this.#chart.periods[axis]
        const seam = this.#findSeam(lower, upper, holes, axis)
        if (!seam) {
            return null
        }
        const { start, end, shift } = seam
        const lowerSide = TrimmedRegions.#openRing(lower, start, axis, period, 0)
        const upperSide = TrimmedRegions.#openRing(upper, end, axis, period, shift + period)
        const seamNodes = this.#sampleLine(this.#chart.locate(lowerSide[0].uv), this.#chart.locate(upperSide.at(-1).uv))
        const outer = [
            ...lowerSide,
            ...seamNodes.map((node) => TrimmedRegions.#translateNode(node, axis, period)),
            ...upperSide,
            ...seamNodes.toReversed()
        ]
        return this.#placeHoles(outer, holes)
    }

    /**
     * Moves the holes by whole periods into the outer polygon.
     * @param {import('./types.mjs').ChartNode[]} outer Outer polygon in any direction.
     * @param {import('./types.mjs').ParameterLoop[]} loops Hole loops in any period.
     * @returns {import('./types.mjs').TrimmedRegion|null} Region, or null when the polygon has no area or a loop lies outside of it.
     */
    #placeHoles(outer, loops) {
        const polygon = outer.map((node) => node.uv)
        const extents = [0, 1].map((axis) => Math.max(...polygon.map((uv) => uv[axis])) - Math.min(...polygon.map((uv) => uv[axis])))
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
     * @returns {{start: number, end: number, shift: number}|null} Node indexes on both rings and the translation of the upper node,
     *     or null when every tested seam is blocked.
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
        return (
            candidates
                .sort((first, second) => first.cost - second.cost)
                .find(({ start, end, shift }) => {
                    const first = lower.nodes[start].uv
                    const last = TrimmedRegions.#translateNode(upper.nodes[end], axis, shift).uv
                    return !TrimmedRegions.#isBlockedByAny(first, last, sides, axis)
                }) ?? null
        )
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
        /**
         * Returns the position of a point across a line.
         * @param {number[]} origin Point on the line.
         * @param {number[]} direction Direction of the line.
         * @param {number[]} point Point to test.
         * @returns {number} Positive on the left, negative on the right and zero on the line.
         */
        const across = (origin, direction, point) => {
            const [x, y] = [point[0] - origin[0], point[1] - origin[1]]
            const value = direction[0] * y - direction[1] * x
            const length = Math.hypot(...direction)
            return Math.abs(value) <= RELATIVE_SEAM_TOLERANCE * length * Math.max(length, Math.hypot(x, y)) ? 0 : value
        }
        for (const point of [from, to]) {
            if (across(start, seam, point) === 0) {
                const position =
                    ((point[0] - start[0]) * seam[0] + (point[1] - start[1]) * seam[1]) / (seam[0] * seam[0] + seam[1] * seam[1])
                if (position > RELATIVE_SEAM_TOLERANCE && position < 1 - RELATIVE_SEAM_TOLERANCE) {
                    return true
                }
            }
        }
        return across(start, seam, from) * across(start, seam, to) < 0 && across(from, side, start) * across(from, side, end) < 0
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
                const low = Math.min(...values)
                const first = low - Math.floor((low - start) / period) * period
                return [first, first + Math.max(...values) - low]
            })
            .sort((first, second) => first[0] - second[0])
        if (ranges.length === 0) {
            return start
        }
        let best = null
        let covered = Math.max(...ranges.map((range) => range[1])) - period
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
