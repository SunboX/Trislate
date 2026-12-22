import { wireArea } from '../../planar/loops/wire-area.mjs'
import { resolveNaturalBoundIntervals } from '../../geometry/bounds/natural-bound-intervals.mjs'

/**
 * Resolves face repair's natural rectangle when all closed torus trims are holes.
 * The natural-boundary test excludes existing seam and degenerate edges and checks
 * Outer boundary test before free interval subdivision places each new periodic cut.
 * @param {object} face Transferred topology.
 * @param {object} context Retained owner pcurves before natural-bound translations.
 * @returns {object|null} Natural support intervals and per-wire coefficient shifts.
 */
export function resolveToroidalNaturalBoundary(face, context) {
    if (!context?.wires?.length || context.missingSeam) {
        return null
    }
    const wireBounds = []
    for (const { bound, chains } of context.wires) {
        const edges = bound.edges ?? []
        const ids = edges.map((edge) => edge.id)
        if (!edges.length || edges.some((edge, index) => edge.degenerated || (ids[index] && ids.indexOf(ids[index]) !== index))) {
            return null
        }
        const entries = edges.map((edge) => context.entries.find((entry) => entry.edge === edge))
        if (entries.some((entry) => !entry)) {
            return null
        }
        const analyticEdges = entries.map((entry) => ({
            pcurve: { ...entry.pcurve, evaluateUv: entry.evaluateUv },
            first: entry.domain[0],
            last: entry.domain[1],
            reversed: entry.edge.curveMatchesEdgeOrientation === false
        }))
        if (wireArea({ face: { ...face, bounds: [bound] }, analyticEdges }) >= 0) {
            return null
        }
        const hull = chains.flatMap((chain) => chain.pcurve.controlPoints ?? chain.map((sample) => sample.uv))
        wireBounds.push(
            [0, 1].map((axis) => [Math.min(...hull.map((point) => point[axis])), Math.max(...hull.map((point) => point[axis]))])
        )
    }
    return resolveNaturalBoundIntervals(
        [
            [0, Math.PI * 2],
            [0, Math.PI * 2]
        ],
        wireBounds,
        [true, true]
    )
}
