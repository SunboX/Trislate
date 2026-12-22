import { ProjectedPcurveEvaluation } from '../../mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'

/**
 * Removes complete retracing occurrences of one physical edge on the same pcurve.
 * Notched edge repair calls spurious seam repair when the bounded projection lands at the
 * opposite endpoint. Distinct periodic seam banks remain distinct in UV.
 * @param {object[]} inputEdges Physical edge occurrences in source traversal.
 * @param {object[][]} inputChains Retained, shifted working-space pcurves.
 * @returns {{edges: object[], chains: object[][], removedNotches: boolean}} Repaired wire.
 */
export function removeRepeatedPcurveNotches(inputEdges, inputChains) {
    const edges = inputEdges.slice(),
        chains = inputChains.slice()
    let removedNotches = false
    for (let index = 0; index < edges.length && edges.length > 2; index += 1) {
        const previous = (index + edges.length - 1) % edges.length
        const first = edges[previous],
            second = edges[index]
        if ((first.physicalEdgeIdentity ?? first.id) !== (second.physicalEdgeIdentity ?? second.id)) {
            continue
        }
        if (first.curveMatchesEdgeOrientation === second.curveMatchesEdgeOrientation) {
            continue
        }
        const a = chains[previous],
            b = chains[index]
        if (!a[0]?.pcurve || !b[0]?.pcurve) {
            continue
        }
        const rangeA = [a[0].parameter, a.at(-1).parameter].sort((x, y) => x - y)
        const rangeB = [b[0].parameter, b.at(-1).parameter].sort((x, y) => x - y)
        if (!rangeA.every((value, axis) => Number.isFinite(value) && Math.abs(value - rangeB[axis]) <= 1e-9)) {
            continue
        }
        // Notched edge detection uses minimum tolerance and 23 curve projection probes.
        // For two occurrences of one same-parameter curve, equal parameter UVs
        // establish that complete bounded coincidence without geometric guessing.
        let coincident = true
        for (let probe = 0; probe <= 23; probe += 1) {
            const parameter = rangeA[0] + ((rangeA[1] - rangeA[0]) * probe) / 23
            const uvA = ProjectedPcurveEvaluation.evaluateParameters(a[0].pcurve, parameter)
            const uvB = ProjectedPcurveEvaluation.evaluateParameters(b[0].pcurve, parameter)
            if (!uvA || !uvB || Math.hypot(uvA[0] - uvB[0], uvA[1] - uvB[1]) > 1e-7) {
                coincident = false
                break
            }
        }
        if (!coincident) {
            continue
        }
        for (const remove of [previous, index].sort((x, y) => y - x)) {
            edges.splice(remove, 1)
            chains.splice(remove, 1)
        }
        removedNotches = true
        index = -1
    }
    return { edges, chains, removedNotches }
}
