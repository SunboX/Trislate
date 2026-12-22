import { createUvNodeRegistry } from './uv-node-registry.mjs'

/**
 * Registers stored pcurve polygons before constrained triangulation.
 * Mesh generation visits each full increasing-parameter polygon, then orients its
 * links by the topological edge occurrence. Classifier traversal is independent.
 * @param {{samples: object[], reversed: boolean}[]|undefined} chains Stored wire-order polygons.
 * @param {object|null} geometryScale Range, metric deltas and UV tolerances.
 * @returns {{samples: object[], links: number[][], registerNodeIndex: function(number[]): number}|null} Allocated frontier, links and persistent face vertex tool.
 */
export function allocateSurfaceFrontier(chains, geometryScale) {
    if (!chains?.length || !(geometryScale?.toleranceU > 0) || !(geometryScale?.toleranceV > 0)) {
        return null
    }
    const { rangeU, rangeV, deltaU, deltaV, toleranceU, toleranceV } = geometryScale
    const registry = createUvNodeRegistry(toleranceU / deltaU, toleranceV / deltaV, {
        cellSizeU: (14 * toleranceU) / deltaU,
        cellSizeV: (14 * toleranceV) / deltaV
    })
    /**
     * Registers a raw pcurve UV in the same scaled mesh vertex index throughout the meshing pass.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {number} Value.
     */
    const registerNodeIndex = (uv) => registry.register([(uv[0] - rangeU[0]) / deltaU, (uv[1] - rangeV[0]) / deltaV])
    const samples = []
    const links = []
    for (const chain of chains) {
        const nodes = chain.samples.map((sample) => {
            const node = registerNodeIndex(sample.uv)
            if (node === samples.length) {
                samples.push(sample)
            }
            return node
        })
        for (let index = 1; index < nodes.length; index += 1) {
            if (nodes[index - 1] === nodes[index]) {
                continue
            }
            links.push(chain.reversed ? [nodes[index], nodes[index - 1]] : [nodes[index - 1], nodes[index]])
        }
    }
    return { samples, links, registerNodeIndex }
}

/**
 * Restores stored pcurve direction after wire ordering and mesh repair orient physical chains.
 *
 * Degenerate edge repair creates a forward line between its two pole UVs.
 * Original curves retain increasing parameters independently of classifier traversal.
 * @param {object[][]} physicalChains Original physical chains, including generated pole edges.
 * @param {{samples: object[], sourceIndex: number, reversed: boolean}[]} healedChains Healed classifier traversal.
 * @param {Map<object[], object>} sourceEdgeByChain Original chains mapped to their topological edges.
 * @returns {{edge?: object, reversed: boolean, samples: object[], evaluateUv?: object}[]} Stored physical pcurve polygons.
 */
export function buildSurfaceFrontierChains(physicalChains, healedChains, sourceEdgeByChain) {
    return healedChains.map((chain) => {
        const physicalChain = physicalChains[chain.sourceIndex]
        const edge = sourceEdgeByChain.get(physicalChain)
        return edge
            ? {
                  edge,
                  reversed: chain.samples[0].parameter > chain.samples.at(-1).parameter,
                  samples: chain.samples.toSorted((first, last) => first.parameter - last.parameter),
                  evaluateUv: physicalChain[0].projectedUvEvaluator
              }
            : {
                  reversed: chain.reversed,
                  samples: chain.reversed ? chain.samples.slice().reverse() : chain.samples
              }
    })
}
