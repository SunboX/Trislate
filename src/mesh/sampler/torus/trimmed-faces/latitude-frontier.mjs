import { EdgeSampleChainUtils } from '../../sampling/edge-sample-chain-utils.mjs'

/**
 * Heals and allocates the physical edges of a composed latitude band.
 * Shell assembly retains split rail children in wire order. Mesh repair visits
 * each child separately, and mesh generation allocates both pcurves of a shared
 * seam together when its first occurrence is encountered.
 * @param {object[]} lower Increasing-U samples, with optional physical children.
 * @param {object[]} upper Increasing-U samples, with optional physical children.
 * @param {object[]} left Increasing-V seam occurrence.
 * @param {object[]} right Increasing-V seam occurrence.
 * @param {boolean} firstIsUpper Whether the original first wire is the upper rail.
 * @returns {{frontier: object[], classifier: object[], constraintEdges: number[][]}} Retained nodes and material-directed links.
 */
export function buildToroidalLatitudeFrontier(lower, upper, left, right, firstIsUpper) {
    /**
     * Retains source child identity independently of the oriented classifier traversal.
     * @param {object} rail Input rail supplying `physicalPieces`.
     * @param {boolean} upperRail Whether to upper rail.
     * @returns {unknown} Value produced by the current operation.
     */
    const railEntries = (rail, upperRail) => (rail.physicalPieces ?? [rail]).map((samples, sourceIndex) => ({
        samples,
        sourceIndex,
        compositionGroupIndex: samples.computedCompositionGroupIndex ?? sourceIndex,
        upperRail,
        seam: false
    })).sort((a, b) => midpointU(a.samples) - midpointU(b.samples))
    const lowerEntries = railEntries(lower, false)
    const upperEntries = railEntries(upper, true)
    const rightEntry = { samples: right, seam: true, reverse: false }
    const leftEntry = { samples: left, seam: true, reverse: true }
    let cycle = [...lowerEntries, rightEntry, ...upperEntries.toReversed(), leftEntry]
    const firstRail = firstIsUpper ? upperEntries : lowerEntries
    const sourceFirst = firstRail.find((entry) => entry.sourceIndex === 0)
    const parameterDecreasesU = sourceFirst.samples.at(-1).uv[0] < sourceFirst.samples[0].uv[0]
    // Reversing a wire reverses its sequence of physical children as well as
    // each occurrence. Curve storage itself remains in increasing parameters.
    const sourceRail = firstIsUpper ? upper : lower
    // Topology replacement composes each child's edge orientation independently. Child
    // order reverses only with the containing wire: compare the repaired
    // traversal with the original source occurrence, rather than 3D curve alone.
    const reverseChildren = (parameterDecreasesU !== firstIsUpper) !== (sourceRail.sourceCurveReversed === true)
    const groupCount = (firstIsUpper ? upper : lower).compositionGroupCount ?? firstRail.length
    const first = firstRail.find((entry) => entry.compositionGroupIndex === (reverseChildren ? groupCount - 1 : 0))
    const start = cycle.indexOf(first)
    cycle = [...cycle.slice(start), ...cycle.slice(0, start)]
    const healed = EdgeSampleChainUtils.healOrderedWire(cycle)
    const frontier = []
    const classifier = []
    const constraintEdges = []
    const registered = new Set()
    /**
     * Visits one physical pcurve in its material direction.
     * @param {{ samples: { position: number[], uv: number[], parameter?: number, pcurve?: object|null }[], reversed?: boolean, sourceIndex?: number }} entry Entry selected from the current index or cache with `samples`, `seam`, `reverse`.
     * @returns {{ position: number[], uv: number[], parameter?: number, pcurve?: object|null }[]} Value produced by the current operation.
     */
    const directed = (entry) => entry.samples.toSorted((a, b) => entry.seam
        ? (entry.reverse ? b.uv[1] - a.uv[1] : a.uv[1] - b.uv[1])
        : (entry.upperRail ? b.uv[0] - a.uv[0] : a.uv[0] - b.uv[0]))
    /**
     * Binds one retained UV identity without welding its XYZ coordinates.
     * @param {object} sample Input sample supplying `uv`.
     * @returns {number} Value.
     */
    const bind = (sample) => {
        let index = frontier.findIndex((entry) => Math.hypot(entry.uv[0] - sample.uv[0], entry.uv[1] - sample.uv[1]) <= 1e-9)
        if (index < 0) {
            index = frontier.length
            frontier.push(sample)
        }
        return index
    }
    /**
     * Registers in increasing 3D curve parameter order, then applies the occurrence direction to links.
     * @param {{ samples: { position: number[], uv: number[], parameter?: number, pcurve?: object|null }[], reversed?: boolean, sourceIndex?: number }} entry Entry selected from the current index or cache with `samples`.
     * @returns {void}
     */
    const register = (entry) => {
        if (registered.has(entry)) {
            return
        }
        registered.add(entry)
        const ordered = entry.samples.toSorted((a, b) => a.parameter - b.parameter)
        const direction = directed(entry)
        const reverse = direction[0] !== ordered[0]
        const nodes = ordered.map(bind)
        for (let index = 1; index < nodes.length; index += 1) {
            if (nodes[index] === nodes[index - 1]) {
                continue
            }
            constraintEdges.push(reverse ? [nodes[index], nodes[index - 1]] : [nodes[index - 1], nodes[index]])
        }
    }
    for (const entry of healed) {
        classifier.push(...directed(entry).slice(0, -1))
        register(entry)
        if (entry.seam) {
            for (const companion of healed) {
                if (companion.seam) {
                    register(companion)
                }
            }
        }
    }
    return { frontier, classifier, constraintEdges }
}

/**
 * Computes a rail child's U midpoint independently of its 3D curve parameter direction.
 * @param {object[]} samples Samples used by the operation.
 * @returns {number} Value.
 */
function midpointU(samples) {
    return 0.5 * (samples[0].uv[0] + samples.at(-1).uv[0])
}
