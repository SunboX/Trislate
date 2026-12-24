/** Compares points of the parameter plane with straight lines. */
export class SeamGeometry {
    // Smallest distance from a line, relative to its length, at which a point counts as beside it.
    static RELATIVE_TOLERANCE = 1e-9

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
        return Math.abs(value) <= SeamGeometry.RELATIVE_TOLERANCE * length * Math.max(length, Math.hypot(x, y)) ? 0 : value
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
export class HoleRoute {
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
            .map((crossing) =>
                crossing.loop === lower || crossing.loop === upper ? crossing : this.#moveBehind(crossing, start, direction)
            )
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
            const last = crossings.findLastIndex(
                (other) => other.loop === loop && other.shift.every((value, axis) => value === shift[axis])
            )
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
        const [start, end] = [departure, arrival].map(({ position }) =>
            this.#axis === 0 ? [position, this.#level] : [this.#level, position]
        )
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
