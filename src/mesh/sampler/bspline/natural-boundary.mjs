import { GeometricSetBsplineFace } from '../geometric-sets/bspline-faces.mjs'

/**
 * Applies natural boundary insertion for closed tensor-product supports.
 * Existing holes are translated by complete periods. Natural seams pass through
 * the middle of the largest free UV intervals, as widest free interval selection requires.
 * @param {object} surface Doubly periodic B-spline support.
 * @param {object[]} wires Prepared, forward-face pcurve wires.
 * @param {object} settings Edge sampling tolerances.
 * @returns {object[]|null} Natural outer wire followed by translated holes.
 */
export function addBsplineNaturalBoundary(surface, wires, settings) {
    if (!wires.some((wire) => wire?.computedNaturalBoundaryRequired)) {
        return wires
    }
    const originalDomains = [surface.uDomain, surface.vDomain]
    const boxes = wires.map((wire) =>
        [0, 1].map((axis) => {
            const values = wire.classifierLoop.map((sample) => sample.uv[axis])
            return [Math.min(...values), Math.max(...values)]
        })
    )
    const domains = originalDomains.map(([lower, upper], axis) => {
        const period = upper - lower
        let free = [[lower, upper]]
        for (const box of boxes) {
            const [first, last] = box[axis]
            const start = Math.floor((lower - last) / period)
            const stop = Math.ceil((upper - first) / period)
            for (let index = start; index <= stop; index += 1) {
                free = cutIntervals(free, first + index * period, last + index * period)
            }
        }
        let best = null
        for (const interval of free) {
            if (!best || interval[1] - interval[0] > best[1] - best[0]) {
                best = interval
            }
        }
        const shift = best ? (best[0] + best[1]) * 0.5 : 0
        return [shift, shift + period]
    })
    const boundary = GeometricSetBsplineFace.buildBoundary(surface, settings, { domains })
    if (!boundary) {
        return null
    }
    const specs = [
        [0, 0, true],
        [1, 0, false],
        [0, 1, false],
        [1, 1, true]
    ]
    const identities = [{}, {}]
    const edges = specs.map(([axis, end, reversed]) => ({
        id: 0,
        physicalIdentity: identities[axis],
        curveMatchesEdgeOrientation: true,
        transferredParameterRange: domains[1 - axis].slice()
    }))
    const chains = specs.map(([axis, end, reversed], index) => {
        const samples = boundary.edgeIndices[index].map((node, sampleIndex) => ({
            ...boundary.samples[node],
            parameter: boundary.edgeParameters[index][sampleIndex]
        }))
        return { sourceIndex: index, reversed, samples: reversed ? samples.toReversed() : samples }
    })
    const natural = {
        edges,
        healedEdgeSampleChains: chains,
        classifierLoop: boundary.domainLoop,
        isOuterWire: true,
        adaptorBounds: domains
    }
    const holes = wires.map((wire, index) => {
        const shift = domains.map(([lower, upper], axis) => {
            const midpoint = (lower + upper) * 0.5
            const oldMidpoint = (boxes[index][axis][0] + boxes[index][axis][1]) * 0.5
            const period = upper - lower
            return Math.round((midpoint - oldMidpoint) / period) * period
        })
        /**
         * Translates a stored pcurve sample without changing its spatial edge polygon.
         * @param {object} sample Input sample supplying `uv`.
         * @returns {unknown} Value produced by the current operation.
         */
        const translate = (sample) => ({ ...sample, uv: sample.uv.map((value, axis) => value + shift[axis]) })
        return {
            ...wire,
            isOuterWire: false,
            classifierLoop: wire.classifierLoop.map(translate),
            healedEdgeSampleChains: wire.healedEdgeSampleChains.map((chain) => ({ ...chain, samples: chain.samples.map(translate) }))
        }
    })
    return [natural, ...holes]
}

/**
 * Subtracts one occupied interval, retaining interval order for equal-size gaps.
 * @param {unknown[][]} intervals Input intervals supplying `flatMap`.
 * @param {number} first First scalar in the calculation.
 * @param {number} last Last scalar in the calculation.
 * @returns {unknown} Value produced by the current operation.
 */
function cutIntervals(intervals, first, last) {
    return intervals.flatMap(([lower, upper]) => {
        if (last <= lower || first >= upper) {
            return [[lower, upper]]
        }
        const result = []
        if (first > lower) {
            result.push([lower, first])
        }
        if (last < upper) {
            result.push([last, upper])
        }
        return result
    })
}
