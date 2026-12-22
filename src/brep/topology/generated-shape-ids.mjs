const polygonLoopsByScope = new WeakMap()

/**
 * Reserves the stable identities of a translated polygon's line edges. Other topology replacement
 * edges may already occupy its conventional STEP-derived interval, and a loop can
 * have more edges than the spacing between two successive polygon labels.
 * @param {{nextId:number}} scope Transfer-local numeric topology record allocator.
 * @param {object} loop Linked POLY_LOOP record shared between shape representations.
 * @param {number} count Number of edges in the loop.
 * @returns {number} First edge ID. Remaining edges follow in decreasing order.
 */
export function reservePolygonLoopEdgeIds(scope, loop, count) {
    let loops = polygonLoopsByScope.get(scope)
    if (!loops) {
        loops = new WeakMap()
        polygonLoopsByScope.set(scope, loops)
    }
    const previous = loops.get(loop)
    if (previous !== undefined) {
        return previous
    }
    const first = Math.min(scope.nextId, -(loop.id ?? 0) * 1000) - 1
    scope.nextId = first - (count - 1)
    loops.set(loop, first)
    return first
}
