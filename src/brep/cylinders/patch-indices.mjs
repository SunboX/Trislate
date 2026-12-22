import { TorusFacePcurveContext } from '../../mesh/sampler/torus/trimmed-faces/pcurves/face-pcurve-context.mjs'
import { CylinderCutEvents } from './cut-events.mjs'

/** Identifies a wire patch and compares the patch indices across cuts. */
export class CylinderPatchIndices {
    static #INTERSECTION_TOLERANCE = 1e-10

    /**
     * Closed-mode grid splitting places the complete wire in the single patch before tightening each actual edge interval.
     * @param {unknown} chains Ordered edge sample chains for the current wire.
     * @param {unknown[]} patch Patch used by the operation.
     * @returns {number[]} Value.
     */
    static forWire(chains, patch) {
        const [minimum, maximum] = TorusFacePcurveContext.wireBounds(chains)[0]
        const period = patch[1] - patch[0]
        const center = 0.5 * (patch[0] + patch[1])
        const shift = CylinderCutEvents.periodicShift(maximum - CylinderPatchIndices.#INTERSECTION_TOLERANCE, center, period)
        return [Math.max(0, indexFor(minimum + shift + CylinderPatchIndices.#INTERSECTION_TOLERANCE)), indexFor(maximum + shift - CylinderPatchIndices.#INTERSECTION_TOLERANCE) + 1]

        /**
         * Patch index lookup for a single U joint interval, including its neighboring periodic copies.
         * @param {number} value Input value to evaluate or validate.
         * @returns {number} For.
         */
        function indexFor(value) {
            const periods = CylinderCutEvents.periodicShift(value, center, period) / period
            return 1 - Math.trunc(periods < 0 ? periods - 0.5 : periods + 0.5)
        }
    }

    /**
     * Patch assignment tightens the current wire's U index bounds to the selected side of its only cylindrical joint.
     * @param {unknown[]} initial Initial used by the operation.
     * @param {unknown} side Side used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static isOnCutSide(initial, side) {
        if (side === undefined) {
            return initial
        }
        return [side & 1 ? initial[0] : Math.max(initial[0], 1), side & 2 ? initial[1] : Math.min(initial[1], 1)]
    }

    /**
     * Recenters one segment by whole periods before testing whether both segments fit on one patch.
     * @param {unknown} first First operand in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {boolean} Whether the input meets the cylinder patch condition.
     */
    static same(first, second) {
        let [minimum, maximum] = first
        const difference = minimum - second[0]
        if (Math.abs(difference) > 1) {
            minimum -= difference
            maximum -= difference
        }
        const width = Math.max(maximum, second[1]) - Math.min(minimum, second[0])
        return width === 0 || width === 1
    }
}
