import { BoundaryConstraintEdges } from '../bspline/polygons/boundary-constraint-edges.mjs'

/**
 * Collects one closed directed frontier cycle from links whose node allocation is non-cyclic.
 *
 * @private
 * @param {number} nodeCount Expected number of unique frontier nodes.
 * @param {number[][]} boundaryConstraintEdges Directed frontier links.
 * @returns {number[]} Frontier nodes in traversal order, or an empty list if no single cycle visits the expected count.
 */
export function collectClosedFrontierNodeOrder(nodeCount, boundaryConstraintEdges) {
    // Node registration numbers the complete face densely.
    // One wire may use only a sparse subset, including nodes of a previous wire.
    // Bound the dense storage by this wire's own link count.
    const count = boundaryConstraintEdges.length
    const next = new Array(count).fill(undefined)
    /** @type {Map<number, number>|undefined} */
    let sparse
    for (let index = 0; index < count; index += 1) {
        // Preserve the last successor of a repeated node when traversing the wire.
        const [start, end] = boundaryConstraintEdges[index]
        if (Number.isInteger(start) && start >= 0 && start < count) {
            next[start] = end
        } else {
            sparse ??= new Map()
            sparse.set(start, end)
        }
    }
    const first = boundaryConstraintEdges[0]?.[0]
    const order = []
    let node = first
    // Consume each successor as we follow it. Encountering a consumed node other
    // than the starting node indicates a secondary cycle and invalidates the wire.
    while (Number.isInteger(node) && order.length <= nodeCount) {
        const index = node
        if (index >= 0 && index < count) {
            node = next[index]
            next[index] = undefined
        } else {
            node = sparse?.get(index)
            sparse?.delete(index)
        }
        order.push(index)
        if (node === first) {
            return order.length === nodeCount ? order : []
        }
    }
    return []
}

/**
 * Orients a closed analytic frontier so its material polygon lies to the left of every edge.
 *
 * Frontier repair triangulates the polygon left of each directed link. STEP edge and
 * face orientation can leave the reconstructed outer wire clockwise in surface parameters, in
 * which case every link must be reversed before that operation is replayed.
 *
 * @private
 * @param {{uv: number[]}[]} frontierLoop Frontier nodes in allocation order.
 * @param {number[][]} boundaryConstraintEdges Directed topological frontier links.
 * @param {boolean} [isOuterWire=true] Whether the bounded material lies inside this wire.
 * @param {number} [nodeCount=frontierLoop.length] Unique nodes participating in this wire.
 * @returns {void}
 */
export function orientFrontierMaterialToLeft(
    frontierLoop,
    boundaryConstraintEdges,
    isOuterWire = true,
    nodeCount = frontierLoop.length
) {
    const orderedNodeIndexes = collectClosedFrontierNodeOrder(nodeCount, boundaryConstraintEdges)
    if (orderedNodeIndexes.length !== nodeCount) {
        return
    }

    let twiceSignedArea = 0
    for (let index = 0; index < orderedNodeIndexes.length; index += 1) {
        const firstUv = frontierLoop[orderedNodeIndexes[index]]?.uv
        const secondUv = frontierLoop[orderedNodeIndexes[(index + 1) % orderedNodeIndexes.length]]?.uv
        twiceSignedArea += firstUv[0] * secondUv[1] - secondUv[0] * firstUv[1]
    }
    if (twiceSignedArea < 0 === isOuterWire) {
        for (const edge of boundaryConstraintEdges) {
            edge.reverse()
        }
    }
}

/**
 * Reads mesh link insertion orientations in curve allocation order.
 * A simple directed cycle has one outgoing edge at each node, so either endpoint
 * identifies the stored link without a scan through the entire pcurve boundary.
 * @private
 * @param {number[][]} links Curve polygon links with zero-based node IDs before applying occurrence orientation.
 * @param {number[][]} boundary Material-directed links after healing.
 * @returns {(number[]|undefined)[]} References to the first matching boundary pairs, or undefined for unmatched links.
 */
export function resolveFrontierDirections(links, boundary) {
    const outgoing = new Array(boundary.length)
    for (let index = 0; index < boundary.length; index += 1) {
        const edge = boundary[index]
        const start = edge[0]
        const end = edge[1]
        if (start >= boundary.length || outgoing[start] || outgoing[end]?.[1] === start) {
            // Sparse node IDs, collapsed nodes and seam copies need pair indexing.
            // A link may be retraced in the opposite direction. Keep the first occurrence.
            const directed = new Map()
            for (const pair of boundary) {
                const key = BoundaryConstraintEdges.edgeKey(pair[0], pair[1])
                if (!directed.has(key)) {
                    directed.set(key, pair)
                }
            }
            return links.map(([first, last]) => directed.get(BoundaryConstraintEdges.edgeKey(first, last)))
        }
        outgoing[start] = edge
    }
    const result = new Array(links.length)
    for (let index = 0; index < links.length; index += 1) {
        const first = links[index][0]
        const last = links[index][1]
        const forward = outgoing[first]
        const reverse = outgoing[last]
        result[index] = forward?.[1] === last ? forward : reverse?.[1] === first ? reverse : undefined
    }
    return result
}
