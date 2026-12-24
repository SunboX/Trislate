import { BsplineEvaluationTrace } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-polynomials.mjs'
import { NodeLinkIncidence } from './node-incidence.mjs'

/** @import { IndexedReplayLink, ReplayGraph } from './types.mjs' */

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
     * Finds the links that a frontier walks twice with material on both sides, such as the slit from an outline to one of its holes.
     *
     * The frontier crosses itself nowhere, so the links that it walks once enclose the material. A repeated link outside of them belongs
     * to a strip without width. It has no material on either side and stays on the frontier.
     * @param {number[][]} boundaryUvs Boundary vertices in face parameters.
     * @param {number[][]} frontier Boundary links as pairs of vertex indices.
     * @returns {Set<string>} Keys of the links within the material.
     */
    static findSlits(boundaryUvs, frontier) {
        const counts = new Map()
        for (const [first, last] of frontier) {
            const key = BoundaryConstraintEdges.edgeKey(first, last)
            counts.set(key, (counts.get(key) ?? 0) + 1)
        }
        const slits = new Set()
        const outline = frontier.filter(([first, last]) => counts.get(BoundaryConstraintEdges.edgeKey(first, last)) === 1)
        const corners = new Set(outline.flat())
        let isWithin = false
        let end = -1
        for (const [first, last] of frontier) {
            const key = BoundaryConstraintEdges.edgeKey(first, last)
            if (counts.get(key) === 1) {
                continue
            }
            // Successive repeated links lie on the same side of the outline until they reach one of its corners.
            if (first !== end || corners.has(first)) {
                isWithin = BoundaryConstraintEdges.#isEnclosed(boundaryUvs[first], boundaryUvs[last], boundaryUvs, outline)
            }
            end = last
            if (isWithin) {
                slits.add(key)
            }
        }
        return slits
    }

    /**
     * Tests whether the middle of a link lies within closed loops.
     * @param {number[]} first Start of the link in face parameters.
     * @param {number[]} last End of the link.
     * @param {number[][]} boundaryUvs Boundary vertices in face parameters.
     * @param {number[][]} loops Links of the loops in any order and direction.
     * @returns {boolean} Whether a ray from the middle crosses the loops an odd number of times.
     */
    static #isEnclosed(first, last, boundaryUvs, loops) {
        const u = 0.5 * (first[0] + last[0])
        const v = 0.5 * (first[1] + last[1])
        let isEnclosed = false
        for (const [start, end] of loops) {
            const from = boundaryUvs[start]
            const to = boundaryUvs[end]
            if (from[1] > v !== to[1] > v && u < from[0] + ((v - from[1]) * (to[0] - from[0])) / (to[1] - from[1])) {
                isEnclosed = !isEnclosed
            }
        }
        return isEnclosed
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

/** Relates replay triangles to ordered vertices, orientation, and visibility. */
export class ReplayTriangleGeometry {
    /**
     * Converts one flat triangle-index buffer into index triplets.
     *
     * @param {number[]} indices Flat triangle-index buffer.
     * @returns {number[][]} Triangle triplets.
     * @internal
     */
    static toTriangleTriplets(indices) {
        const triangles = []
        for (let index = 0; index < indices.length; index += 3) {
            triangles.push([indices[index], indices[index + 1], indices[index + 2]])
        }
        return triangles
    }

    /**
     * Bounds the U and V coordinates of a point list in one pass.
     *
     * Each bound equals `Math.min(...points.map((point) => point[0]))` and its three siblings: Math.min and
     * Math.max are order-independent, return NaN once any coordinate is NaN, and order -0 below +0, so
     * folding the coordinates one by one gives the same values without four coordinate arrays and spreads.
     * A hole in `points` contributes undefined (NaN), as a hole in the mapped list did when spread.
     * @param {number[][]} points Points whose first two coordinates are bounded; a stored non-array element throws as before.
     * @returns {number[]} `[uMin, uMax, vMin, vMax]`; Infinity and -Infinity for an empty list.
     * @internal
     */
    static coordinateBounds(points) {
        let uMin = Infinity
        let uMax = -Infinity
        let vMin = Infinity
        let vMax = -Infinity
        for (let index = 0; index < points.length; index += 1) {
            const point = points[index]
            const hole = point === undefined && !(index in points)
            const u = hole ? undefined : point[0]
            const v = hole ? undefined : point[1]
            uMin = Math.min(uMin, u)
            uMax = Math.max(uMax, u)
            vMin = Math.min(vMin, v)
            vMax = Math.max(vMax, v)
        }
        return [uMin, uMax, vMin, vMax]
    }

    /**
     * Builds one ordered sequential triangle-id list.
     *
     * The geometry kernel element ids start at `1`, and every new triangle appended through triangle insertion
     * receives the next positive id. Replaying that convention in the JS order payload keeps later
     * packed-map traversal aligned with the domain walk.
     *
     * @param {number} triangleCount Number of live triangles.
     * @returns {number[]} One-based triangle order ids.
     * @internal
     */
    static buildSequentialTriangleOrderIds(triangleCount) {
        return Array.from(
            {
                length: triangleCount
            },
            (unusedValue, index) => index + 1
        )
    }

    /**
     * Reports whether replay instrumentation should log one UV point.
     *
     * @param {number[]|null|undefined} point UV point to inspect.
     * @returns {boolean} `true` when the current node process requests tracing for the point.
     * @internal
     */
    static shouldDebugPoint(point) {
        if (!Array.isArray(point) || point.length < 2) {
            return false
        }

        const debugPoint = BsplineEvaluationTrace.resolveTraceFlags().replayPoint
        return debugPoint.length > 0 && debugPoint === point.map((value) => Number(value.toFixed(6))).join(',')
    }

    /**
     * Formats one replay UV point for compact debug logging.
     *
     * @param {number[]|null|undefined} point UV point to format.
     * @returns {string} Stable rounded UV key.
     * @internal
     */
    static formatDebugPoint(point) {
        return Array.isArray(point) ? point.map((value) => Number(value.toFixed(6))).join(',') : 'n/a'
    }

    /**
     * Builds one adjacency map from shared edges to incident triangle slots.
     *
     * @param {number[][]} triangles Triangle index triplets.
     * @returns {Map<string, {triangleIndex: number, edgeIndex: number}[]>} Shared-edge adjacency.
     * @internal
     */
    static buildTriangleEdgeAdjacency(triangles) {
        const adjacency = new Map()
        for (let triangleIndex = 0; triangleIndex < triangles.length; triangleIndex += 1) {
            const triangle = triangles[triangleIndex]
            for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
                const firstIndex = triangle[edgeIndex]
                const secondIndex = triangle[(edgeIndex + 1) % 3]
                const key = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
                const entries = adjacency.get(key)
                if (entries) {
                    entries.push({
                        triangleIndex,
                        edgeIndex
                    })
                } else {
                    adjacency.set(key, [
                        {
                            triangleIndex,
                            edgeIndex
                        }
                    ])
                }
            }
        }
        return adjacency
    }

    /**
     * Resolves the triangle-local vertex opposite to one shared edge.
     *
     * @param {number[]} triangle Triangle index triplet.
     * @param {number} firstSharedIndex First shared vertex index.
     * @param {number} secondSharedIndex Second shared vertex index.
     * @returns {number} Opposite vertex index.
     * @internal
     */
    static resolveOppositeTriangleVertex(triangle, firstSharedIndex, secondSharedIndex) {
        if (triangle[0] !== firstSharedIndex && triangle[0] !== secondSharedIndex) {
            return triangle[0]
        }
        if (triangle[1] !== firstSharedIndex && triangle[1] !== secondSharedIndex) {
            return triangle[1]
        }
        if (triangle[2] !== firstSharedIndex && triangle[2] !== secondSharedIndex) {
            return triangle[2]
        }
        return undefined
    }
}

/**
 * Maps unordered node pairs to link IDs, with Map get/set/delete semantics and no per-update allocation.
 *
 * Pairs of int32-range node indices with an int32 link ID live in an open-addressing table on typed
 * arrays: linear probing over a power-of-two capacity, at most half full, with backward-shift deletion,
 * so links that are removed and recreated never leave tombstones or force a rehash. Every other key or
 * value goes to an ordinary Map under the former key. A key is stored in exactly one of the two places.
 */
class NodePairTable {
    // Low endpoint of an empty bucket; real low endpoints are never negative.
    static #EMPTY = -1

    #lows = new Int32Array(64).fill(NodePairTable.#EMPTY)
    #highs = new Int32Array(64)
    #ids = new Int32Array(64)
    #count = 0
    /** @type {Map<number|string, unknown>} */
    #other = new Map()

    /**
     * Reads the link stored for an unordered pair.
     * @param {number} first One endpoint.
     * @param {number} last Other endpoint.
     * @returns {unknown} Stored link ID, or undefined when the pair is absent.
     */
    get(first, last) {
        const low = Math.min(first, last)
        const high = Math.max(first, last)
        if (NodePairTable.#isTableKey(low, high)) {
            const slot = this.#find(low, high)
            if (slot >= 0) {
                return this.#ids[slot]
            }
            if (this.#other.size === 0) {
                return undefined
            }
        }
        return this.#other.get(NodePairTable.#otherKey(low, high))
    }

    /**
     * Stores the link of an unordered pair, replacing an earlier one.
     * @param {number} first One endpoint.
     * @param {number} last Other endpoint.
     * @param {unknown} id Link ID.
     * @returns {void}
     */
    set(first, last, id) {
        const low = Math.min(first, last)
        const high = Math.max(first, last)
        if (!NodePairTable.#isTableKey(low, high)) {
            this.#other.set(NodePairTable.#otherKey(low, high), id)
            return
        }
        // Only int32 IDs fit the table; -0 stays in the Map so that reads return it unchanged.
        if (id !== (id | 0) || Object.is(id, -0)) {
            this.#remove(low, high)
            this.#other.set(NodePairTable.#otherKey(low, high), id)
            return
        }
        if (this.#other.size !== 0) {
            this.#other.delete(NodePairTable.#otherKey(low, high))
        }
        const existing = this.#find(low, high)
        if (existing >= 0) {
            this.#ids[existing] = id
            return
        }
        if ((this.#count + 1) * 2 > this.#lows.length) {
            this.#grow()
        }
        const mask = this.#lows.length - 1
        let slot = NodePairTable.#hash(low, high) & mask
        while (this.#lows[slot] !== NodePairTable.#EMPTY) {
            slot = (slot + 1) & mask
        }
        this.#lows[slot] = low
        this.#highs[slot] = high
        this.#ids[slot] = id
        this.#count++
    }

    /**
     * Removes the link stored for an unordered pair.
     * @param {number} first One endpoint.
     * @param {number} last Other endpoint.
     * @returns {void}
     */
    delete(first, last) {
        const low = Math.min(first, last)
        const high = Math.max(first, last)
        if (NodePairTable.#isTableKey(low, high)) {
            this.#remove(low, high)
            if (this.#other.size === 0) {
                return
            }
        }
        this.#other.delete(NodePairTable.#otherKey(low, high))
    }

    /**
     * Removes a table entry and shifts later probes back so that no gap interrupts their sequence.
     * @param {number} low Smaller endpoint.
     * @param {number} high Larger endpoint.
     * @returns {void}
     */
    #remove(low, high) {
        let gap = this.#find(low, high)
        if (gap < 0) {
            return
        }
        const mask = this.#lows.length - 1
        let slot = gap
        for (;;) {
            slot = (slot + 1) & mask
            const entryLow = this.#lows[slot]
            if (entryLow === NodePairTable.#EMPTY) {
                break
            }
            const home = NodePairTable.#hash(entryLow, this.#highs[slot]) & mask
            // The entry may move into the gap only if its home bucket is not cyclically inside (gap, slot].
            const reachable = gap <= slot ? home <= gap || home > slot : home <= gap && home > slot
            if (reachable) {
                this.#lows[gap] = entryLow
                this.#highs[gap] = this.#highs[slot]
                this.#ids[gap] = this.#ids[slot]
                gap = slot
            }
        }
        this.#lows[gap] = NodePairTable.#EMPTY
        this.#count--
    }

    /**
     * Finds the bucket of a table pair.
     * @param {number} low Smaller endpoint, a nonnegative int32.
     * @param {number} high Larger endpoint, an int32.
     * @returns {number} Bucket index, or -1 when the pair is absent.
     */
    #find(low, high) {
        const lows = this.#lows
        const mask = lows.length - 1
        let slot = NodePairTable.#hash(low, high) & mask
        for (let entryLow = lows[slot]; entryLow !== NodePairTable.#EMPTY; entryLow = lows[slot]) {
            if (entryLow === low && this.#highs[slot] === high) {
                return slot
            }
            slot = (slot + 1) & mask
        }
        return -1
    }

    /**
     * Doubles the table and reinserts every entry.
     * @returns {void}
     */
    #grow() {
        const lows = this.#lows
        const highs = this.#highs
        const ids = this.#ids
        const capacity = lows.length * 2
        const mask = capacity - 1
        this.#lows = new Int32Array(capacity).fill(NodePairTable.#EMPTY)
        this.#highs = new Int32Array(capacity)
        this.#ids = new Int32Array(capacity)
        for (let index = 0; index < lows.length; index++) {
            if (lows[index] === NodePairTable.#EMPTY) {
                continue
            }
            let slot = NodePairTable.#hash(lows[index], highs[index]) & mask
            while (this.#lows[slot] !== NodePairTable.#EMPTY) {
                slot = (slot + 1) & mask
            }
            this.#lows[slot] = lows[index]
            this.#highs[slot] = highs[index]
            this.#ids[slot] = ids[index]
        }
    }

    /**
     * Reports whether a sorted pair belongs to the typed table: the former triangular-key domain.
     * @param {number} low Smaller endpoint.
     * @param {number} high Larger endpoint.
     * @returns {boolean} Whether both endpoints are integers in [0, 2^26].
     */
    static #isTableKey(low, high) {
        return low >= 0 && high <= 2 ** 26 && Number.isInteger(low) && Number.isInteger(high)
    }

    /**
     * Builds the Map key used outside the typed table, equal to the former `#pairKey` result.
     * @param {number} low Smaller endpoint.
     * @param {number} high Larger endpoint.
     * @returns {number|string} Triangular number for table-domain pairs, canonical string otherwise.
     */
    static #otherKey(low, high) {
        return NodePairTable.#isTableKey(low, high) ? (high * (high + 1)) / 2 + low : BoundaryConstraintEdges.edgeKey(low, high)
    }

    /**
     * Mixes two int32 endpoints into a bucket hash (multiplicative hashing with a final avalanche step).
     * @param {number} low Smaller endpoint.
     * @param {number} high Larger endpoint.
     * @returns {number} Unsigned 32-bit hash.
     */
    static #hash(low, high) {
        let hash = Math.imul(high, 0x9e3779b1) ^ Math.imul(low + 0x7f4a7c15, 0x85ebca77)
        hash ^= hash >>> 15
        hash = Math.imul(hash, 0x2c1b3c6d)
        return (hash ^ (hash >>> 12)) >>> 0
    }
}

/**
 * Owns the derived endpoint lookup of one replay graph and publishes its compatibility links.
 *
 * An owned graph with private endpoint chains needs no pair table: both vertices of a link list it, so the
 * lookup follows their chains. Every other graph keeps a pair table in step with its links.
 */
export class ReplayLinkIndex {
    static #indexes = new WeakMap()

    // Null while the graph's own endpoint chains answer every lookup.
    /** @type {NodePairTable|null} */
    #pairs
    #owned

    /**
     * Creates an endpoint lookup in the graph's physical link order.
     * @param {ReplayGraph} state Replay graph with current live links in allocation order.
     * @param {boolean} owned Whether the graph is exclusively owned by the triangulation builder.
     */
    constructor(state, owned) {
        this.#owned = owned
        this.#pairs = owned && state.nodeLinks instanceof NodeLinkIncidence ? null : ReplayLinkIndex.#buildPairs(state)
    }

    /**
     * Builds a derived index for separately mutable or externally supplied replay maps.
     * @param {ReplayGraph} state Replay graph whose current live links supply the index.
     * @param {boolean} [owned=false] Whether the builder exclusively owns the graph. The private endpoint chains of an
     * owned graph must already list its live links.
     * @returns {void} Updates the supplied state.
     */
    static rebuild(state, owned = false) {
        ReplayLinkIndex.#indexes.set(state, new ReplayLinkIndex(state, owned))
    }

    /**
     * Collects the live links of a graph in a new pair table.
     * @param {ReplayGraph} state Replay graph whose links are read in allocation order.
     * @returns {NodePairTable} Table holding the last link of every endpoint pair.
     */
    static #buildPairs(state) {
        const pairs = new NodePairTable()
        for (const link of state?.links?.values?.() ?? []) {
            pairs.set(link.firstNode, link.lastNode, link.id)
        }
        return pairs
    }

    /**
     * Looks up an endpoint pair in this graph's current representation.
     * @param {ReplayGraph} state Graph this index belongs to.
     * @param {number} first First endpoint index.
     * @param {number} last Second endpoint index.
     * @returns {unknown} Stored link ID, or undefined when the pair is absent.
     */
    #find(state, first, last) {
        if (this.#pairs === null) {
            if (state.nodeLinks instanceof NodeLinkIncidence) {
                return state.nodeLinks.findLink(first, last, state.links)
            }
            // The endpoint chains were handed out; the links themselves still supply the lookup.
            this.#pairs = ReplayLinkIndex.#buildPairs(state)
        }
        return this.#pairs.get(first, last)
    }

    /**
     * Reports whether the triangulation builder still owns the graph's endpoint lookup exclusively.
     * An owned graph has not published its string endpoint keys: `linkIdsByKey` is not maintained and the
     * typed pair table answers every lookup. A graph without an index, or with a published one, is not owned.
     * @param {ReplayGraph} state Graph whose endpoint index is queried; it is not modified.
     * @returns {boolean} Whether an owned endpoint index is registered for the graph.
     */
    static isOwned(state) {
        return ReplayLinkIndex.#indexes.get(state)?.#owned === true
    }

    /**
     * Drops a completed triangle-only operation or publishes writable maps before returning a live graph.
     * Like the preexisting map, Map.values() retains physical allocation/deletion order.
     * Both diagnostic maps can then change independently.
     * @param {ReplayGraph} state Graph with live links and a compatibility map.
     * @param {boolean} [retainState=true] Whether callers will continue to use the graph.
     * @returns {ReplayGraph|undefined} Published graph, or undefined after releasing a completed graph.
     */
    static release(state, retainState = true) {
        if (!retainState) {
            ReplayLinkIndex.#indexes.delete(state)
            return undefined
        }
        const index = ReplayLinkIndex.#forState(state)
        if (index.#owned) {
            for (const link of state.links.values()) {
                state.linkIdsByKey.set(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode), link.id)
            }
            index.#owned = false
            // The caller may now replace the links or the endpoint lists independently.
            index.#pairs ??= ReplayLinkIndex.#buildPairs(state)
        }
        return state
    }

    /**
     * Copies the endpoint map for a writable replay branch. A private source has yet to publish its
     * endpoint keys. Its physical link allocation order supplies the initial Map for the new branch.
     * @param {ReplayGraph} state Source graph, private or independently writable.
     * @returns {Map<string, number>} Independent compatibility map with the source's insertion order.
     */
    static copyStoredIds(state) {
        const keys = new Map(state?.linkIdsByKey ?? [])
        if (ReplayLinkIndex.#indexes.get(state)?.#owned) {
            for (const link of state.links.values()) {
                keys.set(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode), link.id)
            }
        }
        return keys
    }

    /**
     * Registers a link and, for a normal insertion into an exposed graph, its external string key.
     * @param {ReplayGraph} state Graph whose compatibility map may be published.
     * @param {IndexedReplayLink} link Live link whose endpoints and ID are registered.
     * @param {boolean} [recordCompatibility=false] Whether to write the public string key for an exposed graph.
     * @returns {void} Updates the supplied state.
     */
    static register(state, link, recordCompatibility = false) {
        const index = ReplayLinkIndex.#forState(state)
        if (recordCompatibility && !index.#owned) {
            state.linkIdsByKey.set(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode), link.id)
        }
        index.#pairs?.set(link.firstNode, link.lastNode, link.id)
    }

    /**
     * Forgets the current link, retaining a newer substitution at its former endpoints.
     * @param {ReplayGraph} state Graph whose endpoint index is being queried or updated.
     * @param {IndexedReplayLink} link Live or recently removed link.
     * @returns {void} Updates the supplied state.
     */
    static unregister(state, link) {
        const index = ReplayLinkIndex.#forState(state)
        if (index.#owned || index.#pairs.get(link.firstNode, link.lastNode) === link.id) {
            index.#pairs?.delete(link.firstNode, link.lastNode)
        }
    }

    /**
     * Keeps externally writable endpoint maps synchronized after the link's physical removal.
     * @param {ReplayGraph} state Graph whose compatibility map may be published.
     * @param {IndexedReplayLink} link Removed link whose endpoint key may be exposed.
     * @returns {void} Updates the supplied state.
     */
    static forgetStoredKey(state, link) {
        if (!ReplayLinkIndex.#forState(state).#owned) {
            state.linkIdsByKey.delete(BoundaryConstraintEdges.edgeKey(link.firstNode, link.lastNode))
        }
    }

    /**
     * Reads an exact stored frontier occurrence, including externally replaced map entries.
     * @param {ReplayGraph} state Graph whose compatibility map may be published.
     * @param {number} first First endpoint index.
     * @param {number} last Second endpoint index.
     * @returns {number|undefined} Stored link ID, or undefined when the pair is absent.
     */
    static findStoredId(state, first, last) {
        const index = ReplayLinkIndex.#indexes.get(state)
        return index && index.#owned
            ? index.#find(state, first, last)
            : state.linkIdsByKey.get(BoundaryConstraintEdges.edgeKey(first, last))
    }

    /**
     * Finds one live link. Private builders have a single authoritative endpoint lookup.
     * Caller-provided and previously published states retain the original slot validation and
     * fallback against their independently mutable compatibility map.
     * @param {ReplayGraph} state Graph with live links and a compatibility map.
     * @param {number} first First endpoint index.
     * @param {number} last Second endpoint index.
     * @returns {unknown} Value produced by the current replay state link ID.
     */
    static resolveId(state, first, last) {
        const index = ReplayLinkIndex.#forState(state)
        const id = index.#find(state, first, last)
        if (index.#owned) {
            return id
        }
        const link = id === undefined ? undefined : state.links.get(id)
        const low = Math.min(first, last)
        const high = Math.max(first, last)
        if (link && Math.min(link.firstNode, link.lastNode) === low && Math.max(link.firstNode, link.lastNode) === high) {
            return id
        }
        if (id !== undefined) {
            index.#pairs.delete(first, last)
        }
        const recordedId = state.linkIdsByKey.get(BoundaryConstraintEdges.edgeKey(low, high))
        const recorded = recordedId === undefined ? undefined : state.links.get(recordedId)
        if (!recorded) {
            return undefined
        }
        index.#pairs.set(recorded.firstNode, recorded.lastNode, recorded.id)
        return recordedId
    }

    /**
     * Returns the existing endpoint index, or reconstructs it from a caller's live links.
     * @param {ReplayGraph} state Graph whose endpoint index is being queried or updated.
     * @returns {ReplayLinkIndex} Current derived endpoint index.
     */
    static #forState(state) {
        let index = ReplayLinkIndex.#indexes.get(state)
        if (!index) {
            ReplayLinkIndex.rebuild(state)
            index = ReplayLinkIndex.#indexes.get(state)
        }
        return index
    }
}
