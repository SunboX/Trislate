import { adjustPeriodicParameterRange } from '../../../../../brep/curves/periodic-parameter-range.mjs'

/** Resolves seam anchors and ranges at a spherical pole. */
export class SphericalPoleSeam {
    /**
     * Applies missing seam repair's comparison with the fictive spherical pole wire.
     * A common endpoint within parameter tolerance takes precedence over the
     * pole wire's exact zero; otherwise zero is the nearest endpoint to the origin.
     * @param {number} endingU Oriented original wire's stored pcurve endpoint U.
     * @returns {number} shell assembly's periodic grid lower bound.
     */
    static resolvePoleSeamAnchor(endingU) {
        const candidate = SphericalPoleSeam.#normalizeEndingU(endingU)
        return Math.abs(candidate) < 1e-9 ? candidate : 0
    }

    /**
     * Selects missing seam repair's nearest common endpoint across an original wire.
     * Common endpoints within parameter tolerance outrank the fictive pole wire's zero;
     * otherwise that pole endpoint supplies the cut without identifying a model.
     * @param {number[]} endingUs Raw oriented pcurve endpoint U values.
     * @returns {number} shell assembly lower U.
     */
    static #resolveWirePoleSeamAnchor(endingUs) {
        let common = null
        for (const endingU of endingUs) {
            const candidate = SphericalPoleSeam.#normalizeEndingU(endingU)
            if (Math.abs(candidate) < 1e-9 && (common === null || Math.abs(candidate) < Math.abs(common))) {
                common = candidate
            }
        }
        return common ?? 0
    }

    /**
     * Retains missing seam repair's selected cut through rectangular-surface construction.
     * Face repair first moves a negative cut into the natural period, then
     * Rectangularly trimmed surface applies periodic interval adjustment to both bounds.
     * Adding the period before this normalization changes the upper bound's rounding.
     * @param {number[]} endingUs Original oriented pcurve endpoint parameters.
     * @returns {number[]} Rectangular support's increasing U bounds.
     */
    static resolveWirePoleSeamRange(endingUs) {
        let selected = SphericalPoleSeam.#resolveWirePoleSeamAnchor(endingUs)
        if (selected < 0) {
            selected += PERIOD
        }
        return adjustPeriodicParameterRange([selected, selected + PERIOD], [0, PERIOD])
    }

    /**
     * Normalizes an endpoint around the fictive pole wire's zero in operation order.
     * @param {number} endingU Ending u used by the operation.
     * @returns {number} Value produced by the current ending u.
     */
    static #normalizeEndingU(endingU) {
        return endingU + (Math.abs(endingU) <= PERIOD / 2 ? 0
            : (endingU > 0 ? -PERIOD : PERIOD) * Math.floor(Math.abs(endingU) / PERIOD + 0.5))
    }
}

const PERIOD = Math.PI * 2
