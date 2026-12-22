import { EdgeSampleChainUtils } from '../../sampling/edge-sample-chain-utils.mjs'

/**
 * Allocates physical torus polygons after shape traversal ordering and mesh repair.
 * Material chains are oriented with the face interior on their left; numeric
 * parameters retain each underlying 3D curve's independent storage direction.
 * @param {{samples: object[], identity: object}[]} occurrences Physical pcurve occurrences.
 * @returns {object} Classifier, allocated frontier, and directed constraints.
 */
export function buildComposedToroidalWire(occurrences) {
    const chains = occurrences.map((entry) => entry.samples)
    const ordered = EdgeSampleChainUtils.orderConnectedWire(chains)
    if (ordered.length !== chains.length) {
        return { classifierLoop: [], frontierLoop: [], constraintEdges: [], boundaryConstraintEdges: [] }
    }
    const order = ordered.map((entry) => entry.sourceIndex)
    const reversedBySource = new Map(
        ordered.map((entry) => [entry.sourceIndex, entry.samples[0].parameter > entry.samples.at(-1).parameter])
    )
    // Curve tessellation stores every pcurve polygon in 3D curve parameter order,
    // independently of the wire occurrence orientation used by wire order check.
    const stored = ordered.map((entry) => ({
        ...entry,
        samples: reversedBySource.get(entry.sourceIndex) ? entry.samples.toReversed() : entry.samples
    }))
    const healed = EdgeSampleChainUtils.healOrderedWire(stored)
    const bySource = new Map(healed.map((entry) => [entry.sourceIndex, entry.samples]))
    const classifierLoop = healed.flatMap((entry) =>
        (reversedBySource.get(entry.sourceIndex) ? entry.samples.toReversed() : entry.samples).slice(0, -1)
    )
    const frontierLoop = []
    const constraintEdges = []
    const boundaryConstraintEdges = []
    const visited = new Set()
    for (const sourceIndex of order) {
        const identity = occurrences[sourceIndex].identity
        if (visited.has(identity)) {
            continue
        }
        visited.add(identity)
        // Mesh generation visits both pcurves of a shared seam together.
        for (const index of order.filter((index) => occurrences[index].identity === identity)) {
            const samples = bySource.get(index)
            const reversed = reversedBySource.get(index)
            const stored = samples
            const nodes = stored.map((sample) => {
                let node = frontierLoop.findIndex((entry) => Math.hypot(entry.uv[0] - sample.uv[0], entry.uv[1] - sample.uv[1]) <= 1e-9)
                if (node < 0) {
                    node = frontierLoop.length
                    frontierLoop.push(sample)
                }
                return node
            })
            for (let offset = 1; offset < nodes.length; offset += 1) {
                const link = [nodes[offset - 1], nodes[offset]]
                constraintEdges.push(link)
                boundaryConstraintEdges.push(reversed ? link.toReversed() : link)
            }
        }
    }
    return {
        classifierLoop,
        frontierLoop,
        constraintEdges,
        boundaryConstraintEdges,
        ...(globalThis.process?.env?.DEBUG_TORUS_REPLAY_FACE_ID ? { debugWorkingChains: stored.map((entry) => entry.samples) } : {})
    }
}
