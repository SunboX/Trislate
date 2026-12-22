/** Unwraps sampled UV loops and normalizes coordinates against periodic support. */
export class PeriodicUv {
    /**
     * Unwraps periodic U coordinates so a trimmed cylinder/cone loop stays continuous across the seam.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} loopSamples Sampled loop values.
     * @returns {number[][]} Continuous UV loop.
     * @internal
     */
    static unwrapLoopUvs(surface, loopSamples) {
        if (surface?.type === 'torus') {
            return PeriodicUv.unwrapCoordinates(loopSamples, [true, true])
        }

        if (surface?.type !== 'cylinder' && surface?.type !== 'cone' && surface?.type !== 'sphere') {
            return loopSamples.map((sample) => sample.uv.slice())
        }

        return PeriodicUv.unwrapCoordinates(loopSamples, [true, false])
    }

    /**
     * Unwraps periodic loop coordinates dimension-by-dimension.
     *
     * @param {{uv: number[]}[]} loopSamples Sampled loop values.
     * @param {boolean[]} periodicAxes Periodicity flags for UV axes.
     * @param {{preserveDirectedBranch?: boolean}} [options={}] Optional full-period branch behavior.
     * @returns {number[][]} Continuous UV loop.
     * @internal
     */
    static unwrapCoordinates(loopSamples, periodicAxes, options = {}) {
        const unwrapped = []
        let previousUv = null
        for (const sample of loopSamples) {
            const currentUv = sample.uv.slice()
            if (previousUv !== null) {
                for (let axisIndex = 0; axisIndex < periodicAxes.length; axisIndex += 1) {
                    if (!periodicAxes[axisIndex]) {
                        continue
                    }
                    while (currentUv[axisIndex] - previousUv[axisIndex] > Math.PI) {
                        currentUv[axisIndex] -= Math.PI * 2
                    }
                    while (currentUv[axisIndex] - previousUv[axisIndex] < -Math.PI) {
                        currentUv[axisIndex] += Math.PI * 2
                    }
                }
            }
            unwrapped.push(currentUv)
            previousUv = currentUv
        }

        if (options?.preserveDirectedBranch !== true) {
            for (let axisIndex = 0; axisIndex < periodicAxes.length; axisIndex += 1) {
                if (!periodicAxes[axisIndex]) {
                    continue
                }
                PeriodicUv.#minimizeAxisSpan(unwrapped, axisIndex)
            }
        }

        return unwrapped
    }

    /**
     * Re-centers one periodic UV axis onto the minimum-span interval that covers all samples.
     *
     * Sequential seam unwrapping keeps neighboring points continuous, but it can still leave the whole
     * loop offset across an arbitrary branch cut. Choosing the interval opposite the largest circular gap
     * implements the periodic pcurve filtering more closely and keeps toroidal trim spans compact.
     *
     * @param {number[][]} uvs Mutable UV coordinates.
     * @param {number} axisIndex Periodic axis index.
     * @returns {void}
     * @private
     */
    static #minimizeAxisSpan(uvs, axisIndex) {
        if ((uvs?.length ?? 0) < 2) {
            return
        }

        const period = Math.PI * 2
        const normalized = uvs.map((uv, index) => ({
            index,
            value: PeriodicUv.normalizeValue(uv[axisIndex], period)
        }))
        const sorted = normalized.slice().sort((left, right) => left.value - right.value)
        let cutValue = sorted[0].value
        let bestGap = -1

        for (let index = 0; index < sorted.length; index += 1) {
            const current = sorted[index].value
            const next = index === sorted.length - 1 ? sorted[0].value + period : sorted[index + 1].value
            const gap = next - current
            if (gap > bestGap) {
                bestGap = gap
                cutValue = next >= period ? next - period : next
            }
        }

        for (const uv of uvs) {
            let value = PeriodicUv.normalizeValue(uv[axisIndex], period)
            while (value < cutValue - 1e-9) {
                value += period
            }
            uv[axisIndex] = value
        }
    }

    /**
     * Normalizes one periodic coordinate into the `[0, period)` interval.
     *
     * @param {number} value Periodic coordinate.
     * @param {number} period Wrap period.
     * @returns {number} Normalized coordinate.
     * @internal
     */
    static normalizeValue(value, period) {
        let normalized = value % period
        if (normalized < 0) {
            normalized += period
        }
        const seamTolerance = Math.max(Math.abs(period) * 1e-12, 1e-12)
        if (Math.abs(normalized) <= seamTolerance || Math.abs(period - normalized) <= seamTolerance) {
            return 0
        }
        return normalized
    }
}
