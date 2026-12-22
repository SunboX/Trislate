import { adjustPeriodicParameterRange } from '../../../../brep/curves/periodic-parameter-range.mjs'

/** Resolves toroidal wire placement across a missing periodic seam. */
export class TorusSeamPlacement {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9

    /**
     * Returns nearest periodic offset's translation, preserving its exact half-period tie.
     * @param {number} value Input value to evaluate or validate.
     * @param {number} target Target used by the operation.
     * @param {number} period Period in the current parameter space.
     * @returns {number} Value.
     */
    static adjustTorusParameterByPeriod(value, target, period) {
        const difference = value - target
        if (Math.abs(difference) <= 0.5 * period) {
            return 0
        }
        return (difference > 0 ? -period : period) * Math.floor(Math.abs(difference) / period + 0.5)
    }

    /**
     * Returns wire validation's signed U opening from oriented pcurve endpoint displacements.
     * @param {{ bound: object, chains: object[] }} wire Wire with edge occurrences in traversal order with `chains`, `reverseWorkingWire`.
     * @returns {number} Value.
     */
    static torusWireUOpening(wire) {
        let displacement = 0
        for (const chain of wire.chains.flatMap((parent) => parent.replacementChains ?? [parent])) {
            displacement += chain.at(-1).uv[0] - chain[0].uv[0]
        }
        // Wire validation accepts a winding within one tenth of a complete period.
        if (Math.abs(Math.abs(displacement) - TAU) >= 0.1 * TAU) {
            return 0
        }
        return Math.sign(displacement) * (wire.reverseWorkingWire ? -1 : 1)
    }

    /**
     * Places the second U-open wire against the first as missing seam repair does.
     * The face's forward working orientation and the original bound order select the material side.
     * @param {object[]} wires Two projected working wires in topology order.
     * @param {number[][]} vBounds Individual stored pcurve extrema before any translation.
     * @returns {object|null} Raw translations and the rectangular support's V interval.
     */
    static resolveTorusWirePlacement(wires, vBounds) {
        const openings = wires.map(TorusSeamPlacement.torusWireUOpening)
        if (openings.length !== 2 || openings.some((opening) => !opening)) {
            return null
        }
        const [first, second] = vBounds
        const shift = TorusSeamPlacement.adjustTorusParameterByPeriod(
            0.5 * (second[0] + second[1]),
            0.5 * (first[0] + first[1] + openings[0] * (TAU + TorusSeamPlacement.#PARAMETRIC_COINCIDENCE_TOLERANCE)),
            TAU
        )
        // Seam repair takes the union of the measured boxes before translating the 2D curve coefficients.
        const minimum = Math.min(first[0], second[0] + shift)
        const maximum = Math.max(first[1], second[1] + shift)
        const origin = maximum - minimum <= TAU ? 0.5 * (minimum + maximum - TAU) : 0
        const canonical = origin - TAU * Math.floor(origin / TAU)
        const trimV = adjustPeriodicParameterRange([canonical, canonical + TAU], [0, TAU])
        return { openings, shifts: [0, shift], minimum, maximum, trimV }
    }
}

const TAU = Math.PI * 2
