/** Identifies, orders, and indexes triangulation edges constrained by polygon boundaries. */
export class BoundaryConstraintEdges {
    /**
     * Resolves the constrained frontier edge pairs for a boundary point set.
     *
     * @param {number} boundaryCount Number of boundary vertices.
     * @param {number[][]|null|undefined} constraintEdges Optional explicit constrained edge pairs.
     * @returns {number[][]} Ordered constrained edge pairs.
     */
    static resolveEdgePairs(boundaryCount, constraintEdges = null) {
        if (Array.isArray(constraintEdges) && constraintEdges.length > 0) {
            return constraintEdges
                .map((edge) => [Number(edge?.[0]), Number(edge?.[1])])
                .filter(([firstIndex, secondIndex]) =>
                    Number.isInteger(firstIndex) &&
                    Number.isInteger(secondIndex) &&
                    firstIndex >= 0 &&
                    secondIndex >= 0 &&
                    firstIndex < boundaryCount &&
                    secondIndex < boundaryCount &&
                    firstIndex !== secondIndex
                )
        }

        return Array.from({ length: boundaryCount }, (unusedValue, index) => [index, (index + 1) % boundaryCount])
    }

    /**
     * Builds the stable boundary-edge key set for one frontier.
     *
     * The keys are those of `resolveEdgePairs` in the same order, added without the intermediate pair and key lists.
     *
     * @param {number} boundaryCount Number of boundary vertices.
     * @param {number[][]|null|undefined} [constraintEdges=null] Optional explicit constrained edge pairs.
     * @returns {Set<string>} Constrained boundary-edge keys.
     */
    static buildEdgeSet(boundaryCount, constraintEdges = null) {
        const edgeKeys = new Set()
        if (Array.isArray(constraintEdges) && constraintEdges.length > 0) {
            for (let index = 0; index < constraintEdges.length; index++) {
                const edge = constraintEdges[index]
                const firstIndex = Number(edge?.[0])
                const secondIndex = Number(edge?.[1])
                if (BoundaryConstraintEdges.#isEdgePair(firstIndex, secondIndex, boundaryCount)) {
                    edgeKeys.add(BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex))
                }
            }
            return edgeKeys
        }

        const edgeCount = BoundaryConstraintEdges.#closedLoopEdgeCount(boundaryCount)
        for (let index = 0; index < edgeCount; index++) {
            edgeKeys.add(BoundaryConstraintEdges.edgeKey(index, (index + 1) % boundaryCount))
        }
        return edgeKeys
    }

    /**
     * Builds the oriented boundary-edge order for one frontier.
     *
     * The edges are those of `resolveEdgePairs` in the same order, recorded without the intermediate pair list.
     *
     * @param {number} boundaryCount Number of boundary vertices.
     * @param {number[][]|null|undefined} [constraintEdges=null] Optional explicit constrained edge pairs.
     * @param {'stored'|'boundary'} [orientationMode='stored'] Whether explicit directions describe stored links or boundary traversal.
     * @returns {Map<string, number[]>} Edge-key to ordered `[firstIndex, secondIndex]` boundary edge map. Every pair is a new array.
     */
    static buildEdgeOrder(boundaryCount, constraintEdges = null, orientationMode = 'stored') {
        const boundaryEdgeOrder = new Map()
        if (Array.isArray(constraintEdges) && constraintEdges.length > 0) {
            for (let index = 0; index < constraintEdges.length; index++) {
                const edge = constraintEdges[index]
                const firstIndex = Number(edge?.[0])
                const secondIndex = Number(edge?.[1])
                if (BoundaryConstraintEdges.#isEdgePair(firstIndex, secondIndex, boundaryCount)) {
                    BoundaryConstraintEdges.#recordOrderedEdge(boundaryEdgeOrder, boundaryCount, firstIndex, secondIndex, orientationMode)
                }
            }
            return boundaryEdgeOrder
        }

        const edgeCount = BoundaryConstraintEdges.#closedLoopEdgeCount(boundaryCount)
        for (let index = 0; index < edgeCount; index++) {
            BoundaryConstraintEdges.#recordOrderedEdge(
                boundaryEdgeOrder,
                boundaryCount,
                index,
                (index + 1) % boundaryCount,
                orientationMode
            )
        }
        return boundaryEdgeOrder
    }

    /**
     * Records one constrained edge under its undirected key, oriented for the requested mode.
     *
     * @param {Map<string, number[]>} boundaryEdgeOrder Destination map; a later edge with the same key replaces the pair in place.
     * @param {number} boundaryCount Number of boundary vertices.
     * @param {number} firstIndex Stored first vertex of the edge.
     * @param {number} secondIndex Stored second vertex of the edge.
     * @param {'stored'|'boundary'} orientationMode Whether explicit directions describe stored links or boundary traversal.
     * @returns {void}
     */
    static #recordOrderedEdge(boundaryEdgeOrder, boundaryCount, firstIndex, secondIndex, orientationMode) {
        const followsBoundaryTraversal = (firstIndex + 1) % boundaryCount === secondIndex
        const opposesBoundaryTraversal = (secondIndex + 1) % boundaryCount === firstIndex
        // Explicit constraint pairs preserve the stored mesh edge direction. That storage
        // direction is independent of the polygon walk and can therefore oppose the material-side
        // boundary traversal. Triangle orientation and cavity reconstruction must use the latter;
        // the undirected key continues to preserve the stored link's identity.
        const orderedEdge =
            orientationMode === 'boundary' && opposesBoundaryTraversal && !followsBoundaryTraversal
                ? [secondIndex, firstIndex]
                : [firstIndex, secondIndex]
        boundaryEdgeOrder.set(BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex), orderedEdge)
    }

    /**
     * Applies the validity rule of `resolveEdgePairs` to one explicit constraint pair.
     *
     * @param {number} firstIndex First vertex after numeric conversion; NaN for an absent value.
     * @param {number} secondIndex Second vertex after numeric conversion; NaN for an absent value.
     * @param {number} boundaryCount Number of boundary vertices.
     * @returns {boolean} Whether both are distinct integer vertices of the boundary.
     */
    static #isEdgePair(firstIndex, secondIndex, boundaryCount) {
        return (
            Number.isInteger(firstIndex) &&
            Number.isInteger(secondIndex) &&
            firstIndex >= 0 &&
            secondIndex >= 0 &&
            firstIndex < boundaryCount &&
            secondIndex < boundaryCount &&
            firstIndex !== secondIndex
        )
    }

    /**
     * Resolves how many closed-loop edges `Array.from({ length: boundaryCount })` enumerates (ECMAScript ToLength).
     *
     * @param {number} boundaryCount Number of boundary vertices; a fractional count truncates, a negative or NaN count gives none.
     * @returns {number} Nonnegative integer edge count.
     */
    static #closedLoopEdgeCount(boundaryCount) {
        const count = Math.trunc(Number(boundaryCount))
        return count > 0 ? Math.min(count, Number.MAX_SAFE_INTEGER) : 0
    }

    /**
     * Builds one stable edge key from two vertex indices.
     *
     * @param {number} firstIndex First vertex index.
     * @param {number} secondIndex Second vertex index.
     * @returns {string} Stable edge key.
     */
    static edgeKey(firstIndex, secondIndex) {
        return firstIndex < secondIndex ? `${firstIndex},${secondIndex}` : `${secondIndex},${firstIndex}`
    }
}
