import { ReplayCircumcircleSelection } from '../../../src/mesh/sampler/bspline/polygons/replay-circle-selection.mjs'

/**
 * Binds flat triangles to the circle-cell selector of one Delaunay pass.
 *
 * @param {number[][]} positions Mesh vertices before the super-triangle nodes are appended.
 * @param {{id: number, nodes: number[]}[]} triangles Triangle ids and node triplets in bind order.
 * @param {number[]|null} [cellCounts=null] Optional reference circle cell counts per axis.
 * @returns {object} Mutable circle-cell selector.
 */
export function buildCircleSelector(positions, triangles, cellCounts = null) {
    const selector = ReplayCircumcircleSelection.buildCircleSelectionContext(positions, positions, cellCounts)
    for (const { id, nodes } of triangles) {
        selector.bindNodeValues(id, nodes[0], nodes[1], nodes[2], nodes)
    }
    return selector
}
