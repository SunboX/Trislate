/** Resolves toroidal range splitting and periodic segment coordinates. */
export class TorusRangeSplitter {
    /**
     * Filters one torus parameter series the same way the torus range splitter keeps boundary params.
     *
     * @param {number[]} values Boundary parameter values.
     * @param {number[]} range Trimmed parameter range.
     * @param {number} stepsNb Torus step count.
     * @param {number} scale Filter scale for this parameter axis.
     * @returns {number[]} Filtered parameter values.
     * @internal
     */
    static fillRangeParams(values, range, stepsNb, scale) {
        const sorted = TorusRangeSplitter.#collectUniqueRangeParameters(values, range)
        if (sorted.length === 0) {
            return []
        }

        const averageStep = TorusRangeSplitter.#calculateAverageParameterStep(sorted)
        const diff = Math.abs(range[1] - range[0])
        let step = averageStep > 0 ? averageStep : diff / Math.max(stepsNb, 1)
        step = Math.max(step, diff / Math.max(stepsNb, 1) / 2)

        let standardStep = diff / Math.max(sorted.length, 1)
        if (step > standardStep) {
            standardStep = step
        }
        standardStep *= scale

        const retained = []
        for (const value of sorted) {
            const shouldInsert = retained.every((candidate) => Math.abs(candidate - value) > standardStep)
            if (shouldInsert) {
                retained.push(value)
            }
        }

        return retained
    }

    /**
     * Computes the average positive spacing of one sorted parameter list.
     *
     * @param {number[]} values Sorted parameter values.
     * @returns {number} Average parameter spacing or `-1`.
     * @private
     */
    static #calculateAverageParameterStep(values) {
        let total = 0
        let count = 0
        for (let index = 1; index < values.length; index += 1) {
            const diff = Math.abs(values[index] - values[index - 1])
            if (diff > 1e-7) {
                total += diff
                count += 1
            }
        }

        return count > 0 ? total / count : -1
    }

    /**
     * Rebuilds the exact indexed-map parameter source before sorting.
     *
     * toroidal parameter subdivision receives an `indexed map<double>` for each parameter
     * axis. The map removes exact duplicates before the average-step and standard-step calculations.
     * This prevents repeated wire corner values from biasing retained
     * torus surface rows.
     *
     * @param {number[]} values Boundary parameter values.
     * @param {number[]} range Trimmed parameter range.
     * @returns {number[]} Unique sorted parameters inside the range.
     * @private
     */
    static #collectUniqueRangeParameters(values, range) {
        const unique = new Map()
        for (const value of values ?? []) {
            if (!Number.isFinite(value) || value < range[0] - 1e-9 || value > range[1] + 1e-9) {
                continue
            }

            unique.set(value, value)
        }

        return [...unique.values()].sort((left, right) => left - right)
    }
}
