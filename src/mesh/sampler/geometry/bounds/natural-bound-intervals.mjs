import { pcurveWireArea } from '../../../../brep/topology/wires/wire-vertices.mjs'
import { LongLists } from '../../../../runtime/data-utils.mjs'
import { ProjectedPcurveEvaluation } from '../../bspline/projected-pcurves/iso-pcurve.mjs'
import { SurfaceChart } from '../../general/surface-chart.mjs'

const TAU = 2 * Math.PI

/**
 * Extends the parameter range of the wires of a face to the part of its surface that they leave without a border.
 *
 * A wire that only cuts a hole into a closed surface leaves everything else. A wire that runs once around a surface leaves the part up
 * to the pole on its material side. All other wires enclose the face themselves.
 */
export class NaturalRange {
    /**
     * Resolves the range of a face from the ranges of its wires.
     *
     * Every wire was projected for itself. Its parameters can lie in another period than those of the wire around it.
     * @param {import('../types.mjs').RangeWire[]} wires Wires of the face with their ranges.
     * @param {object} surface Support surface, in the parameters and the length unit of the wires.
     * @param {number} tolerance Distance in the length unit of the surface below which two points count as the same.
     * @returns {number[][]} Lowest and highest U and V of the face. Several wires cover one period at most.
     */
    static unite(wires, surface, tolerance) {
        if (wires.length === 1) {
            return NaturalRange.resolve(wires[0].range, wires, surface, tolerance)
        }
        const { periods } = new SurfaceChart(surface, tolerance)
        const placed = wires.map((wire) => ({ ...wire, range: [] }))
        const range = periods.map((period, axis) => {
            const ranges = wires.map((wire) => wire.range[axis])
            const [first, last] = ranges.reduce((widest, other) => (other[1] - other[0] > widest[1] - widest[0] ? other : widest))
            for (const [index, [low, high]] of ranges.entries()) {
                const shift = period ? adjustByPeriod(0.5 * (low + high), 0.5 * (first + last), period) : 0
                placed[index].range[axis] = [low + shift, high + shift]
            }
            const low = LongLists.minimum(placed.map((wire) => wire.range[axis][0]))
            const high = LongLists.maximum(placed.map((wire) => wire.range[axis][1]))
            return [low, period ? Math.min(high, low + period) : high]
        })
        return NaturalRange.resolve(range, placed, surface, tolerance)
    }

    /**
     * Resolves the range that a face covers.
     * @param {number[][]} range Lowest and highest U and V of all wires.
     * @param {import('../types.mjs').RangeWire[]} wires Wires of the face.
     * @param {object} surface Support surface, in the parameters and the length unit of the wires.
     * @param {number} tolerance Distance in the length unit of the surface below which two points count as the same.
     * @returns {number[][]} Lowest and highest U and V of the face. This is the given range when the wires enclose the face.
     */
    static resolve(range, wires, surface, tolerance) {
        const extents = SurfaceChart.measureExtents(surface)
        const rings = []
        for (const wire of wires) {
            const turns = NaturalRange.#countTurns(wire, extents)
            if (turns.some(Boolean)) {
                rings.push(turns)
            }
        }
        if (rings.length > 1) {
            return range
        }
        if (rings.length === 1) {
            return NaturalRange.#extendToPole(range, rings[0], surface, tolerance)
        }
        // A loop as wide as the surface contains its seam or winds around it.
        const isNarrow = range.every(([low, high], axis) => high - low < 0.999 * extents[axis])
        const chart = isNarrow ? new SurfaceChart(surface, tolerance) : null
        // A surface that passes every place twice shows its other side at the second time. The direction of a loop then tells nothing.
        const isRest = chart?.isClosed && (chart.isDoubled ? NaturalRange.#areApart(wires) : NaturalRange.#isHole(wires))
        return isRest ? chart.limits : range
    }

    /**
     * Tests whether a face reaches beyond its wires. Only their directions tell then which part of the surface it covers, so that none
     * of them is an outer border that runs the wrong way.
     * @param {{sameSense?: boolean, bounds: {sameSense?: boolean}[]}} face Face with the directions of its bounds.
     * @param {{chains: import('../types.mjs').RangeWire['chains']}[]} wires Wires in the order of the bounds.
     * @param {object} surface Support surface in the source unit.
     * @param {{lengthUnitScale?: number, repairPrecision?: number, modelPrecision?: number}} settings Unit and precision of the face.
     * @returns {boolean} Whether the wires leave a part of the surface without a border, as a hole in a closed surface does.
     */
    static exceedsWires(face, wires, surface, settings) {
        const points = wires.flatMap(({ chains }) =>
            chains.flatMap((samples) => samples[0].pcurve?.controlPoints ?? samples.map(({ uv }) => uv))
        )
        if (points.length === 0) {
            return false
        }
        const range = [0, 1].map((axis) => {
            const values = points.map((point) => point[axis])
            return [LongLists.minimum(values), LongLists.maximum(values)]
        })
        const directed = wires.map(({ chains }, index) => ({
            chains,
            isReversed: (face.sameSense !== false) !== (face.bounds[index].sameSense !== false)
        }))
        const precision = Number(settings.repairPrecision ?? settings.modelPrecision) || 0
        const tolerance = Math.max(precision, 1e-7 / (Number(settings.lengthUnitScale) || 1))
        return NaturalRange.resolve(range, directed, surface, tolerance) !== range
    }

    /**
     * Extends the range of a ring to the end of the surface on its material side.
     * @param {number[][]} range Lowest and highest U and V of the ring.
     * @param {number[]} turns Its signed turns in U and V, with the material on the left.
     * @param {object} surface Support surface.
     * @param {number} tolerance Smallest distance between different points.
     * @returns {number[][]} Range up to the pole, or the given range when the surface has none on this side.
     */
    static #extendToPole(range, turns, surface, tolerance) {
        const along = turns[0] ? 0 : 1
        const across = 1 - along
        const [low, high] = range[across]
        const position = 0.5 * (low + high)
        const chart = new SurfaceChart(surface, tolerance)
        // The left side of a path towards higher U has higher V. That of a path towards higher V has lower U.
        const left = along === 0 ? turns[0] : -turns[1]
        const side = along === 0 && chart.showsOtherSide([range[0][0], position]) ? -left : left
        // A circle that crosses the axis meets it again after each turn.
        const period = chart.periods[across] ?? (surface.basisCurve?.type === 'circle' ? TAU : 0)
        const distances = chart.poles
            .filter((pole) => pole.axis === across)
            .flatMap(({ value }) => [value - period, value, value + period])
            .map((value) => side * (value - position))
            .filter((distance) => distance > 0)
        if (distances.length === 0) {
            return range
        }
        const pole = position + side * LongLists.minimum(distances)
        const extended = []
        extended[along] = chart.limits[along]
        extended[across] = [Math.min(low, pole), Math.max(high, pole)]
        return extended
    }

    /**
     * Counts how often a wire runs around the surface.
     * @param {import('../types.mjs').RangeWire} wire Wire with the parameters at the ends of its edges.
     * @param {number[]} extents Extent of the surface in U and V.
     * @returns {number[]} -1, 0 or 1 for U and V, seen with the material on the left.
     */
    static #countTurns({ chains, isReversed }, extents) {
        return extents.map((extent, axis) => {
            let distance = 0
            for (const samples of chains) {
                distance += samples.at(-1).uv[axis] - samples[0].uv[axis]
            }
            return Math.abs(distance) > 0.5 * extent ? Math.sign(distance) * (isReversed ? -1 : 1) : 0
        })
    }

    /**
     * Tests whether several wires lie beside each other, so that none of them can be the outer border.
     * @param {import('../types.mjs').RangeWire[]} wires Closed wires. Without their ranges, nothing is known.
     * @returns {boolean} Whether the middle of another wire lies outside of every wire.
     */
    static #areApart(wires) {
        return wires.every(({ range }) =>
            wires.some((other) =>
                range?.some(([low, high], axis) => {
                    const middle = 0.5 * (other.range[axis][0] + other.range[axis][1])
                    return middle < low || middle > high
                })
            )
        )
    }

    /**
     * Tests whether the wire that encloses the most has the material outside.
     * @param {import('../types.mjs').RangeWire[]} wires Closed wires.
     * @returns {boolean} Whether all wires are holes.
     */
    static #isHole(wires) {
        let largest = 0
        for (const { chains, isReversed } of wires) {
            const area = pcurveWireArea(
                chains.map((samples) => {
                    const { pcurve, parameter: first } = samples[0]
                    const last = samples.at(-1).parameter
                    return {
                        curve: pcurve,
                        curveType: pcurve.type,
                        range: [Math.min(first, last), Math.max(first, last)],
                        reversed: first > last,
                        /**
                         * Evaluates the stored curve of the edge.
                         * @param {number} parameter Curve parameter between the ends of the edge.
                         * @returns {number[]} Surface parameters.
                         */
                        value2d: (parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
                    }
                })
            )
            if (Math.abs(area) > Math.abs(largest)) {
                largest = isReversed ? -area : area
            }
        }
        return largest < 0
    }
}

/**
 * Chooses natural-bound seams in the largest free periodic intervals.
 * Natural boundary insertion cuts each stored wire's UV hull out of the
 * support intervals, then shifts existing wires into the new natural rectangle.
 * @param {number[][]} naturalBounds Natural U/V support bounds.
 * @param {number[][][]} wireBounds Stored pcurve hulls, in original wire order.
 * @param {boolean[]} periodicAxes Whether each support axis is closed.
 * @returns {{bounds:number[][],wireShifts:number[][],isBlocked:boolean}|null} Natural rectangle, coefficient translations and
 *     whether the wires leave no free interval on an axis, so that the rectangle divides at least one of them.
 */
export function resolveNaturalBoundIntervals(naturalBounds, wireBounds, periodicAxes) {
    if (
        naturalBounds?.length !== 2 ||
        periodicAxes?.length !== 2 ||
        !Array.isArray(wireBounds) ||
        wireBounds.some((wire) => wire?.length !== 2) ||
        [...naturalBounds, ...wireBounds.flat()].some((range) => range?.length !== 2 || !range.every(Number.isFinite))
    ) {
        return null
    }
    const free = naturalBounds.map((range) => [range.slice()])
    for (const bounds of wireBounds) {
        for (let axis = 0; axis < 2; axis += 1) {
            if (periodicAxes[axis]) {
                cutInterval(free[axis], bounds[axis], naturalBounds[axis][1] - naturalBounds[axis][0])
            }
        }
    }
    const bounds = naturalBounds.map((range, axis) => {
        if (!periodicAxes[axis]) {
            return range.slice()
        }
        const shift = findBestInterval(free[axis])
        return [shift, shift + (range[1] - range[0])]
    })
    const centers = bounds.map(([first, last]) => 0.5 * (first + last))
    const wireShifts = wireBounds.map((wire) =>
        wire.map((range, axis) =>
            periodicAxes[axis]
                ? adjustByPeriod(0.5 * (range[0] + range[1]), centers[axis], naturalBounds[axis][1] - naturalBounds[axis][0])
                : 0
        )
    )
    // The subtraction expects wires that are narrower than the surface. A slot that winds around it leaves no interval either.
    const isWinding = wireBounds.some((wire) =>
        wire.some(([first, last], axis) => periodicAxes[axis] && last - first >= naturalBounds[axis][1] - naturalBounds[axis][0])
    )
    return { bounds, wireShifts, isBlocked: isWinding || free.some((intervals) => intervals.length === 0) }
}

/**
 * Subtracts periodic intervals in two ordered passes during face repair.
 * @param {number[][]} intervals Input intervals supplying `splice`.
 * @param {number[]} added Added used by the operation.
 * @param {number} period Period in the current parameter space.
 * @returns {void}
 */
function cutInterval(intervals, added, period) {
    for (let pass = 0; pass < 2; pass += 1) {
        for (let index = 0; index < intervals.length; index += 1) {
            const interval = intervals[index].slice()
            const shift = adjustByPeriod(pass ? added[0] : added[1], 0.5 * (interval[0] + interval[1]), period)
            const from = added[0] + shift
            const to = added[1] + shift
            if (to <= interval[0] || from >= interval[1]) {
                continue
            }
            if (from > interval[0]) {
                if (to < interval[1]) {
                    intervals.splice(index, 0, interval.slice())
                    intervals[index + 1][0] = to
                }
                intervals[index][1] = from
            } else if (to < interval[1]) {
                intervals[index][0] = to
            } else {
                intervals.splice(index--, 1)
            }
        }
    }
}

/**
 * Retains the first interval when several free spans have the same maximum length.
 * @param {number[][]} intervals Intervals used by the operation.
 * @returns {number} Best interval.
 */
function findBestInterval(intervals) {
    let shift = 0
    let maximum = -1
    for (const [first, last] of intervals) {
        if (last - first <= maximum) {
            continue
        }
        maximum = last - first
        shift = first + 0.5 * maximum
    }
    return shift
}

/**
 * Applies nearest periodic offset without introducing a canonical-period round trip.
 * @param {number} value Input value to evaluate or validate.
 * @param {number} target Target used by the operation.
 * @param {number} period Period in the current parameter space.
 * @returns {number} Value.
 */
function adjustByPeriod(value, target, period) {
    const difference = value - target
    const absolutePeriod = Math.abs(period)
    if (Math.abs(difference) <= 0.5 * absolutePeriod) {
        return 0
    }
    if (absolutePeriod < 1e-100) {
        return difference
    }
    return (difference > 0 ? -absolutePeriod : absolutePeriod) * Math.floor(Math.abs(difference) / absolutePeriod + 0.5)
}
