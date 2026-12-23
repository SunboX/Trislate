/**
 * Splits a sampled edge into the stretches that have a parameter curve of their own. An edge that the seam of a neighboring
 * face divides keeps one sample chain, but each of its pieces is projected separately and is only valid on its own interval.
 *
 * @param {{parameter?: number, pcurve?: object|null}[]} samples Ordered samples of one edge occurrence.
 * @returns {{pcurve: object|null|undefined, first: number|undefined, last: number|undefined}[]} Parameter curves in sample order.
 *     The ends of an undivided edge keep the order of the samples; the ends of a piece ascend.
 */
export function resolvePcurvePieces(samples) {
    const [start] = samples
    const end = samples.at(-1)
    if (samples.every((sample) => sample.pcurve === start.pcurve)) {
        return [{ pcurve: start.pcurve, first: start.parameter, last: end.parameter }]
    }
    const minimum = Math.min(start.parameter, end.parameter)
    const maximum = Math.max(start.parameter, end.parameter)
    return [...new Set(samples.map((sample) => sample.pcurve))].map((pcurve) => {
        // The sample at a cut belongs to only one of the two pieces. The domain of the curve names both of its ends.
        const ends = pcurve?.domain ?? samples.filter((sample) => sample.pcurve === pcurve).map((sample) => sample.parameter)
        return { pcurve, first: Math.max(minimum, Math.min(...ends)), last: Math.min(maximum, Math.max(...ends)) }
    })
}
