import { StraightPcurve } from '../../mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineCurve } from '../surfaces/bspline/curves/curve-and-descriptors.mjs'

/** Classifies cylindrical wire occurrences and finds crossings of the periodic cut. */
export class CylinderCutEvents {
    /**
     * Evaluates the working 2D curve before considering a periodic translation of its coordinates.
     * @param {import("./types.mjs").WorkingPcurve} pcurve Curve descriptor in the owning surface’s UV coordinates.
     * @param {number} parameter Parameter on the input curve, in its own parameterization.
     * @returns {number[]} Value.
     */
    static valueOnPcurve(pcurve, parameter) {
        return pcurve.type === 'line'
            ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
            : BsplineCurve.evaluateParametricPosition(pcurve, parameter, { clampParameter: false }).slice(0, 2)
    }

    /**
     * Nearest periodic offset, as an additive translation.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {number} Value.
     */
    static periodicShift(value, target, period) {
        const delta = value - target
        return Math.abs(delta) <= period / 2 ? 0 : (delta > 0 ? -period : period) * Math.floor(Math.abs(delta) / period + 0.5)
    }

    /**
     * Transition from the two adjacent pcurves at one original wire junction.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @param {number} seam Seam used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {unknown} Value produced by the current operation.
     */
    static junctionEvent(first, second, seam, period) {
        const x = first[0] + CylinderCutEvents.periodicShift(first[0], seam, period) - seam
        const y = second[0] + CylinderCutEvents.periodicShift(second[0], seam, period) - seam
        if ((CylinderCutEvents.#sideOf(x) !== 0 && CylinderCutEvents.#sideOf(x) === CylinderCutEvents.#sideOf(y)) || Math.abs(x - y) >= period / 2) {
            return null
        }
        if (Math.abs(x) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
            return Math.abs(y) < PARAMETRIC_COINCIDENCE_TOLERANCE ? 0.5 * (first[1] + second[1]) : first[1]
        }
        if (Math.abs(y) < PARAMETRIC_COINCIDENCE_TOLERANCE) {
            return second[1]
        }
        return x * y > 0 ? 0.5 * (first[1] + second[1]) : (first[1] * y - second[1] * x) / (y - x)
    }

    /**
     * Encodes interior crossings, point tangencies, and the two ends of overlapping spans.
     * @param {{ index: unknown, parameter: unknown, v: unknown }[]} events Events used by the operation.
     * @param {object} wire Wire with edge occurrences in traversal order.
     * @param {unknown[]} patch Patch used by the operation.
     * @param {unknown} uResolution U resolution used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence.
     * @returns {unknown} Value produced by the current operation.
     */
    static classify(events, wire, patch, uResolution, settings) {
        if (!events.length) {
            return []
        }
        const period = patch[1] - patch[0]
        const values = events.map((event, index) => ({
            ...event,
            side: CylinderCutEvents.#classifySpan(wire, event, events[(index + 1) % events.length], patch[0], period, uResolution, settings)
        }))
        for (let i = 0; i < values.length && values.length > 1; i++) {
            const prev = values.at(i - 1),
                curr = values[i],
                next = values[(i + 1) % values.length]
            if (prev.side === 0 && curr.side === 0 && (curr.v - prev.v) * (next.v - curr.v) > 0) {
                values.splice(i--, 1)
            }
        }
        return values.map((curr, index) => {
            const prev = values.at(index - 1),
                next = values[(index + 1) % values.length]
            const before = CylinderCutEvents.#orientedSide(prev.side, true),
                after = CylinderCutEvents.#orientedSide(curr.side, false)
            let type
            if (!before) {
                type = curr.v > prev.v ? END_TANGENCY : START_TANGENCY
            } else if (!after) {
                type = next.v > curr.v ? START_TANGENCY : END_TANGENCY
            } else if (values.length === 1) {
                type = (before | after) === BOTH ? CROSSING : POINT_TANGENCY
            } else {
                type = before === after ? POINT_TANGENCY : CROSSING
            }
            return { ...curr, before, after, transition: before | after | type }
        })
    }

    /**
     * Selects interior V intervals after reconciling zero-length tangencies at a shared vertex.
     * @param {object} allEvents Input all events supplying `toSorted`.
     * @returns {{ previous: unknown, current: unknown, mayMerge: boolean }[]} Value.
     */
    static intervals(allEvents) {
        const events = allEvents.toSorted((a, b) => a.v - b.v)
        for (let i = 0; i + 1 < events.length; i++) {
            const a = events[i],
                b = events[i + 1],
                first = a.transition,
                second = b.transition
            if (Math.abs(b.v - a.v) > PARAMETRIC_COINCIDENCE_TOLERANCE && a.vertex !== b.vertex) {
                continue
            }
            if ((first & END_TANGENCY && second & START_TANGENCY) || (first & START_TANGENCY && second & END_TANGENCY)) {
                const side = (first | second) & BOTH
                events[i] = { ...a, transition: side | (side === BOTH ? CROSSING : POINT_TANGENCY) }
                events.splice(i + 1, 1)
            }
        }
        let parity = 0,
            tangency = 0,
            initialSide = 0
        const spans = []
        for (const [i, event] of events.entries()) {
            if (tangency === 0 && parity % 2 === 1) {
                spans.push({ previous: events[i - 1], current: event, mayMerge: i > 1 || i + 1 < events.length })
            }
            const t = event.transition,
                side = t & BOTH
            if (t & CROSSING) {
                parity++
            } else if (t & (START_TANGENCY | END_TANGENCY)) {
                tangency += t & START_TANGENCY ? 1 : -1
                if (!initialSide) {
                    initialSide = side
                } else if (initialSide !== side) {
                    parity++
                }
            }
        }
        return spans
    }

    /**
     * Signed deviation from a U-isoparametric line whose direction is increasing V.
     * @param {number} u U coordinate in the surface parameter space.
     * @returns {number} Value.
     */
    static #sideOf(u) {
        return u < -INTERSECTION_TOLERANCE ? LEFT : u > INTERSECTION_TOLERANCE ? RIGHT : 0
    }

    /**
     * Classifies each pcurve span between consecutive intersections.
     * @param {object} wire Wire with edge occurrences in traversal order with `chains`.
     * @param {object} start Input start supplying `index`, `parameter`.
     * @param {object} end Input end supplying `parameter`, `index`.
     * @param {number} seam Seam used by the operation.
     * @param {number} period Period in the current parameter space.
     * @param {number} uResolution U resolution used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`, `modelPrecision`, `edgeToleranceById`.
     * @returns {number} Value.
     */
    static #classifySpan(wire, start, end, seam, period, uResolution, settings) {
        const chains = wire.chains
        const chain = chains[start.index]
        // Two events on the same occurrence can delimit the rest of the closed wire.
        const crossesRangeEnd = chain.reversed ? start.parameter <= end.parameter : start.parameter >= end.parameter
        let wrap = start.index === end.index && crossesRangeEnd
        let first = true,
            shift = 0,
            previous = 0,
            code = 0
        for (let i = start.index; ; i = (i + 1) % chains.length) {
            const c = chains[i]
            const from = i === start.index && first ? start.parameter : c.domain[c.reversed ? 1 : 0]
            const to = i === end.index && !wrap ? end.parameter : c.domain[c.reversed ? 0 : 1]
            const increment = (to - from) / 4
            // Span classification checks five equally spaced evaluations, including both ends.
            const count = Math.abs(increment) < PARAMETRIC_COINCIDENCE_TOLERANCE ? 1 : 5
            const maximum = Math.max(1, (settings.modelPrecision ?? 0) * settings.lengthUnitScale)
            const tol = Math.max(COINCIDENCE_TOLERANCE, Math.min(maximum, (settings.edgeToleranceById.get(c.edge.id) ?? 0) * settings.lengthUnitScale))
            for (let j = 0; j < count; j++) {
                const raw = CylinderCutEvents.valueOnPcurve(c.pcurve, from + j * increment)[0]
                if (first) {
                    shift = CylinderCutEvents.periodicShift(raw, seam, period)
                } else if (j === 0) {
                    shift = CylinderCutEvents.periodicShift(raw - previous, 0, period)
                }
                previous = raw + shift
                const side = CylinderCutEvents.#sideOf(previous - seam)
                if (side && Math.abs(previous - seam) > Math.max(INTERSECTION_TOLERANCE, uResolution * tol)) {
                    code |= side
                }
                first = false
            }
            if (i === end.index) {
                if (!wrap) {
                    break
                }
                wrap = false
            }
        }
        if (code !== 0) {
            const deviation = seam - previous
            if (Math.abs(Math.abs(deviation) - period) < 0.1 * period) {
                return BOTH | (deviation > 0 ? POSITIVE_PERIOD : 0)
            }
            if (code === BOTH) {
                return 0
            }
        }
        return code
    }

    /**
     * Resolves a full-turn flag separately before and after an intersection.
     * @param {unknown} code Code used by the operation.
     * @param {boolean} previous Previous flag in the calculation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #orientedSide(code, previous) {
        if ((code & BOTH) !== BOTH) {
            return code
        }
        return ((code & POSITIVE_PERIOD) !== 0) === previous ? RIGHT : LEFT
    }
}

// Bit flags distinguishing segment sides from intersection transitions.
const LEFT = 1,
    RIGHT = 2,
    BOTH = LEFT | RIGHT,
    POSITIVE_PERIOD = 4
const CROSSING = 8,
    START_TANGENCY = 16,
    END_TANGENCY = 32,
    POINT_TANGENCY = 64
const INTERSECTION_TOLERANCE = 1e-10,
    PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9,
    COINCIDENCE_TOLERANCE = 1e-7
