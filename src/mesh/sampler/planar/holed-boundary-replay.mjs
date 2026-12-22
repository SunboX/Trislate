import { ReplayBoundaryTriangles } from '../bspline/polygons/boundary-triangles.mjs'

/**
 * Applies the constrained boundary Delaunay pass for a planar multi-loop domain.
 *
 * All retained classifier nodes participate in one Watson insertion batch. Each loop segment is
 * seeded as a frontier link before insertion, then processed while the auxiliary super triangle is
 * still live. Domain classification remains the caller's responsibility.
 *
 * @param {number[][]} boundaryUvs Unique boundary UV nodes in classifier insertion order.
 * @param {number[][]} positions Complete UV node list.
 * @param {number[][]} loopIndexChains Closed boundary chains into `boundaryUvs`.
 * @param {{constraintEdges?: number[][], geometryScale?: object|null}} [options={}] Replay options.
 * @returns {number[][]|null} Replay triangle triplets, or `null` when interior nodes require a separate insertion pass.
 */
export function buildPlanarHoledReplayTriangles(boundaryUvs, positions, loopIndexChains, options = {}) {
    if (positions.length !== boundaryUvs.length) {
        return null
    }

    const constraintEdges = options?.constraintEdges ?? buildPlanarLoopConstraintEdges(loopIndexChains)
    const replay = ReplayBoundaryTriangles.buildBaseTriangulation(boundaryUvs, positions, {
        boundaryInsertionOrder: 'sum',
        constraintEdges,
        ...(options?.geometryScale ? { geometryScale: options.geometryScale } : {})
    })
    return replay.triangles
}

/**
 * Flattens closed loop chains into the frontier-link allocation order supplied by the classifier.
 *
 * @param {number[][]} loopIndexChains Boundary node-index chains.
 * @returns {number[][]} Oriented frontier node pairs.
 * @private
 */
function buildPlanarLoopConstraintEdges(loopIndexChains) {
    const edges = []
    for (const loop of loopIndexChains) {
        for (let index = 0; index < loop.length; index += 1) {
            const firstIndex = loop[index]
            const secondIndex = loop[(index + 1) % loop.length]
            if (firstIndex !== secondIndex) {
                edges.push([firstIndex, secondIndex])
            }
        }
    }
    return edges
}
