/**
 * Applies shared vertex lookup, including shared vertex tolerances.
 * A repeated nonclosed physical edge has no common vertex with itself.
 * @param {object} first First physical edge occurrence.
 * @param {object} second Neighboring physical edge occurrence.
 * @param {object} [settings] Working scale and shared vertex tolerances.
 * @returns {boolean} Whether mesh repair may connect their pcurves.
 */
export function haveCommonEdgeVertex(first, second, settings = {}) {
    const firstIds = [first.startVertexId, first.endVertexId]
    const secondIds = [second.startVertexId, second.endVertexId]
    // Split edges may carry generated string identities for their shared
    // Topological vertex, alongside numeric identities from the STEP entities.
    if (![...firstIds, ...secondIds].every((id) => Number.isFinite(id) || (typeof id === 'string' && id.length > 0))) {
        return false
    }
    if ((first.physicalEdgeIdentity ?? first.id) === (second.physicalEdgeIdentity ?? second.id)) {
        return firstIds[0] === firstIds[1]
    }
    if (firstIds.some((id) => secondIds.includes(id))) {
        return true
    }
    const scale = Number(settings.lengthUnitScale) || 1
    /**
     * Reads each endpoint's tolerance before pcurve healing.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `startVertexId`, `endVertexId`.
     * @param {number} index Zero-based index in the current sequence.
     * @returns {number} Value.
     */
    function tolerance(edge, index) {
        return Math.max(
            1e-7 / scale,
            edge.vertexTolerances?.[index] ?? 0,
            settings.vertexToleranceById?.get([edge.startVertexId, edge.endVertexId][index]) ?? 0
        )
    }
    const secondTolerance = Math.max(tolerance(second, 0), tolerance(second, 1))
    return [first.start, first.end].some((point, index) => {
        const limit = tolerance(first, index) + secondTolerance
        return [second.start, second.end].some((other) => {
            const delta = point.map((value, axis) => value - other[axis])
            return delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2] < limit * limit
        })
    })
}
