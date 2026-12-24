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
    return { bounds, wireShifts, isBlocked: free.some((intervals) => intervals.length === 0) }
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
