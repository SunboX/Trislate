import { createPolygonClassifier } from '../../../brep/topology/faces/face-classifiers.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { BoundaryConstraintEdges } from '../bspline/polygons/boundary-constraint-edges.mjs'
import { LongLists } from '../../../runtime/data-utils.mjs'

/**
 * Schedules mutable edge records directly by their unique first-slot ranks.
 *
 * Mutable edge records derive ranks from distinct triangle slots, allowing the legalizer to avoid
 * heap nodes and logarithmic reordering while retaining identical ascending-rank traversal.
 */
export class DenseRankEdgeCandidateQueue {
    #edgeIdsByRank
    #ranksByEdgeId
    #versionsByEdgeId
    #occupiedWords
    #occupiedWordSummaries
    #minimumRank
    #size

    /**
     * Creates an empty dense rank queue.
     */
    constructor() {
        this.#edgeIdsByRank = []
        this.#ranksByEdgeId = []
        this.#versionsByEdgeId = []
        this.#occupiedWords = []
        this.#occupiedWordSummaries = []
        this.#minimumRank = Infinity
        this.#size = 0
    }

    /**
     * Returns the number of current candidate identities.
     *
     * @returns {number} Current candidate count.
     */
    get size() {
        return this.#size
    }

    /**
     * Inserts or updates one edge at its structurally unique slot rank.
     *
     * @param {{edgeId: number, rank: number, version: number}} record Live edge record.
     * @returns {boolean} `true` when inserted, or `false` when updated.
     */
    upsert(record) {
        const existingRank = this.#ranksByEdgeId[record.edgeId]
        const occupiedEdgeId = this.#edgeIdsByRank[record.rank]
        if (occupiedEdgeId !== undefined && occupiedEdgeId !== record.edgeId) {
            // A live edge rank is unique. A different pending identity at this rank is therefore a
            // stale snapshot displaced by the same local mutation that produced the new record.
            this.#ranksByEdgeId[occupiedEdgeId] = undefined
            this.#versionsByEdgeId[occupiedEdgeId] = undefined
            this.#size -= 1
        }

        if (existingRank !== undefined && existingRank !== record.rank && this.#edgeIdsByRank[existingRank] === record.edgeId) {
            this.#edgeIdsByRank[existingRank] = undefined
            this.#clearRankOccupied(existingRank)
        }
        if (existingRank === undefined) {
            this.#size += 1
        }

        this.#edgeIdsByRank[record.rank] = record.edgeId
        this.#markRankOccupied(record.rank)
        this.#ranksByEdgeId[record.edgeId] = record.rank
        this.#versionsByEdgeId[record.edgeId] = record.version
        this.#minimumRank = Math.min(this.#minimumRank, record.rank)
        return existingRank === undefined
    }

    /**
     * Removes one pending edge identity.
     *
     * @param {number} edgeId Numeric edge identity.
     * @returns {boolean} `true` when a candidate was removed.
     */
    remove(edgeId) {
        const rank = this.#ranksByEdgeId[edgeId]
        if (rank === undefined) {
            return false
        }

        if (this.#edgeIdsByRank[rank] === edgeId) {
            this.#edgeIdsByRank[rank] = undefined
            this.#clearRankOccupied(rank)
        }
        this.#ranksByEdgeId[edgeId] = undefined
        this.#versionsByEdgeId[edgeId] = undefined
        this.#size -= 1
        if (this.#size === 0) {
            this.#minimumRank = Infinity
        }
        return true
    }

    /**
     * Removes invalid candidates until the next current live edge record is found.
     *
     * @param {{getById: function(number): (object|undefined)}} edgeIndex Live numeric edge index.
     * @returns {object|undefined} Next current live record, or `undefined` when exhausted.
     */
    shift(edgeIndex) {
        while (this.#size > 0) {
            const rank = this.#findNextOccupiedRank(this.#minimumRank)

            const edgeId = this.#edgeIdsByRank[rank]
            const version = this.#versionsByEdgeId[edgeId]
            this.#edgeIdsByRank[rank] = undefined
            this.#clearRankOccupied(rank)
            this.#ranksByEdgeId[edgeId] = undefined
            this.#versionsByEdgeId[edgeId] = undefined
            this.#size -= 1
            this.#minimumRank = this.#size === 0 ? Infinity : rank + 1

            const record = edgeIndex.getById(edgeId)
            if (record && record.rank === rank && record.version === version) {
                return record
            }
        }
        return undefined
    }

    /**
     * Marks one numeric rank as occupied in the base and summary bitmaps.
     *
     * @param {number} rank Occupied integer edge rank.
     * @returns {void}
     * @private
     */
    #markRankOccupied(rank) {
        const wordIndex = Math.floor(rank / 32)
        const rankBit = 1 << (rank % 32)
        const previousWord = this.#occupiedWords[wordIndex] ?? 0
        if ((previousWord & rankBit) !== 0) {
            return
        }

        this.#occupiedWords[wordIndex] = (previousWord | rankBit) >>> 0
        if (previousWord !== 0) {
            return
        }

        const summaryWordIndex = Math.floor(wordIndex / 32)
        const summaryBit = 1 << (wordIndex % 32)
        this.#occupiedWordSummaries[summaryWordIndex] = ((this.#occupiedWordSummaries[summaryWordIndex] ?? 0) | summaryBit) >>> 0
    }

    /**
     * Clears one numeric rank from the base bitmap and empties its summary bit when necessary.
     *
     * @param {number} rank Vacated integer edge rank.
     * @returns {void}
     * @private
     */
    #clearRankOccupied(rank) {
        const wordIndex = Math.floor(rank / 32)
        const rankBit = 1 << (rank % 32)
        const previousWord = this.#occupiedWords[wordIndex] ?? 0
        const nextWord = (previousWord & ~rankBit) >>> 0
        if (nextWord === previousWord) {
            return
        }

        this.#occupiedWords[wordIndex] = nextWord
        if (nextWord !== 0) {
            return
        }

        const summaryWordIndex = Math.floor(wordIndex / 32)
        const summaryBit = 1 << (wordIndex % 32)
        const summaryWord = this.#occupiedWordSummaries[summaryWordIndex] ?? 0
        this.#occupiedWordSummaries[summaryWordIndex] = (summaryWord & ~summaryBit) >>> 0
    }

    /**
     * Finds the least occupied rank at or after one inclusive lower bound.
     *
     * @param {number} minimumRank Inclusive starting rank.
     * @returns {number} Least occupied rank, or `Infinity` when no rank remains.
     * @private
     */
    #findNextOccupiedRank(minimumRank) {
        const startingWordIndex = Math.floor(minimumRank / 32)
        const startingBitOffset = minimumRank % 32
        const startingWord = this.#occupiedWords[startingWordIndex] ?? 0
        const startingCandidates = (startingWord & (0xffffffff << startingBitOffset)) >>> 0
        if (startingCandidates !== 0) {
            const bitOffset = 31 - Math.clz32(startingCandidates & -startingCandidates)
            return startingWordIndex * 32 + bitOffset
        }

        const nextWordIndex = startingWordIndex + 1
        let summaryWordIndex = Math.floor(nextWordIndex / 32)
        let summaryBitOffset = nextWordIndex % 32
        while (summaryWordIndex < this.#occupiedWordSummaries.length) {
            const summaryWord = this.#occupiedWordSummaries[summaryWordIndex] ?? 0
            const summaryCandidates = (summaryWord & (0xffffffff << summaryBitOffset)) >>> 0
            if (summaryCandidates !== 0) {
                const wordBitOffset = 31 - Math.clz32(summaryCandidates & -summaryCandidates)
                const wordIndex = summaryWordIndex * 32 + wordBitOffset
                const occupiedWord = this.#occupiedWords[wordIndex]
                const rankBitOffset = 31 - Math.clz32(occupiedWord & -occupiedWord)
                return wordIndex * 32 + rankBitOffset
            }
            summaryWordIndex += 1
            summaryBitOffset = 0
        }

        return Infinity
    }
}

/**
 * Maintains at most one current candidate node per numeric edge identity.
 */
export class IndexedEdgeCandidateQueue {
    #nodes
    #positionsByEdgeId

    /**
     * Creates an empty indexed candidate heap.
     */
    constructor() {
        this.#nodes = []
        this.#positionsByEdgeId = []
    }

    /**
     * Returns the number of current candidate nodes.
     *
     * @returns {number} Current candidate count.
     */
    get size() {
        return this.#nodes.length
    }

    /**
     * Inserts or updates one current live edge snapshot.
     *
     * @param {{edgeId: number, key: string, rank: number, version: number}} record Live edge record.
     * @returns {boolean} `true` when a new node was inserted, or `false` when an existing node was updated.
     */
    upsert(record) {
        const existingPosition = this.#positionsByEdgeId[record.edgeId]
        if (existingPosition !== undefined) {
            const node = this.#nodes[existingPosition]
            node.key = record.key
            node.rank = record.rank
            node.version = record.version
            const updatedPosition = this.#bubbleUp(existingPosition)
            this.#sinkDown(updatedPosition)
            return false
        }

        const node = {
            edgeId: record.edgeId,
            key: record.key,
            rank: record.rank,
            version: record.version
        }
        const nodeIndex = this.#nodes.length
        this.#nodes.push(node)
        this.#positionsByEdgeId[node.edgeId] = nodeIndex
        this.#bubbleUp(nodeIndex)
        return true
    }

    /**
     * Removes one pending numeric edge identity.
     *
     * @param {number} edgeId Numeric edge identity to remove.
     * @returns {boolean} `true` when a node was removed.
     */
    remove(edgeId) {
        const nodeIndex = this.#positionsByEdgeId[edgeId]
        if (nodeIndex === undefined) {
            return false
        }

        this.#removeAt(nodeIndex)
        return true
    }

    /**
     * Removes invalid nodes until the next current live edge record is found.
     *
     * @param {{getById: function(number): (object|undefined)}} edgeIndex Live numeric edge index.
     * @returns {object|undefined} Next current live record, or `undefined` when exhausted.
     */
    shift(edgeIndex) {
        while (this.#nodes.length > 0) {
            const node = this.#removeAt(0)
            const record = edgeIndex.getById(node.edgeId)
            if (record && record.rank === node.rank && record.version === node.version) {
                return record
            }
        }
        return undefined
    }

    /**
     * Removes and returns the node at one heap position.
     *
     * @param {number} nodeIndex Heap node index.
     * @returns {{edgeId: number, key: string, rank: number, version: number}} Removed node.
     * @private
     */
    #removeAt(nodeIndex) {
        const removedNode = this.#nodes[nodeIndex]
        const lastNode = this.#nodes.pop()
        this.#positionsByEdgeId[removedNode.edgeId] = undefined
        if (nodeIndex >= this.#nodes.length) {
            return removedNode
        }

        this.#nodes[nodeIndex] = lastNode
        this.#positionsByEdgeId[lastNode.edgeId] = nodeIndex
        const updatedPosition = this.#bubbleUp(nodeIndex)
        this.#sinkDown(updatedPosition)
        return removedNode
    }

    /**
     * Restores heap order upward from one inserted or updated node.
     *
     * @param {number} nodeIndex Initial heap index.
     * @returns {number} Final heap index.
     * @private
     */
    #bubbleUp(nodeIndex) {
        let currentIndex = nodeIndex
        while (currentIndex > 0) {
            const parentIndex = Math.floor((currentIndex - 1) / 2)
            if (!this.#comesBefore(this.#nodes[currentIndex], this.#nodes[parentIndex])) {
                break
            }

            this.#swapNodes(parentIndex, currentIndex)
            currentIndex = parentIndex
        }
        return currentIndex
    }

    /**
     * Restores heap order downward from one inserted or updated node.
     *
     * @param {number} nodeIndex Initial heap index.
     * @returns {number} Final heap index.
     * @private
     */
    #sinkDown(nodeIndex) {
        let currentIndex = nodeIndex
        while (true) {
            const leftIndex = currentIndex * 2 + 1
            const rightIndex = leftIndex + 1
            let minimumIndex = currentIndex

            if (leftIndex < this.#nodes.length && this.#comesBefore(this.#nodes[leftIndex], this.#nodes[minimumIndex])) {
                minimumIndex = leftIndex
            }
            if (rightIndex < this.#nodes.length && this.#comesBefore(this.#nodes[rightIndex], this.#nodes[minimumIndex])) {
                minimumIndex = rightIndex
            }
            if (minimumIndex === currentIndex) {
                return currentIndex
            }

            this.#swapNodes(currentIndex, minimumIndex)
            currentIndex = minimumIndex
        }
    }

    /**
     * Swaps two heap nodes and updates their dense edge positions.
     *
     * @param {number} firstIndex First heap index.
     * @param {number} secondIndex Second heap index.
     * @returns {void}
     * @private
     */
    #swapNodes(firstIndex, secondIndex) {
        const firstNode = this.#nodes[firstIndex]
        const secondNode = this.#nodes[secondIndex]
        this.#nodes[firstIndex] = secondNode
        this.#nodes[secondIndex] = firstNode
        this.#positionsByEdgeId[secondNode.edgeId] = firstIndex
        this.#positionsByEdgeId[firstNode.edgeId] = secondIndex
    }

    /**
     * Reports whether one node sorts before another.
     *
     * @param {{key: string, rank: number}} firstNode First candidate node.
     * @param {{key: string, rank: number}} secondNode Second candidate node.
     * @returns {boolean} `true` when the first node is the deterministic minimum.
     * @private
     */
    #comesBefore(firstNode, secondNode) {
        return firstNode.rank < secondNode.rank || (firstNode.rank === secondNode.rank && firstNode.key < secondNode.key)
    }
}

/**
 * Collects public nodes in triangle collection order.
 *
 * Initialization binds every frontier node before meshing. Triangle traversal
 * then binds previously unbound interior nodes on their first occurrence in the
 * unoriented domain triangles. Failed range allocations stay available
 * during control but never become public nodes unless an element references them.
 *
 * @param {number[]} indices Domain triangle node indices, before face reversal.
 * @param {number[]} frontierIndices Registered frontier indices in binding order.
 * @returns {{sourceIndices: number[], indices: number[]}} Public allocation order and remapped triangles.
 */
export function collectTriangulationNodes(indices, frontierIndices) {
    const sourceIndices = frontierIndices.slice()
    const bindings = new Map(sourceIndices.map((sourceIndex, publicIndex) => [sourceIndex, publicIndex]))
    const publicIndices = indices.map((sourceIndex) => {
        if (!bindings.has(sourceIndex)) {
            bindings.set(sourceIndex, sourceIndices.length)
            sourceIndices.push(sourceIndex)
        }
        return bindings.get(sourceIndex)
    })
    return { sourceIndices, indices: publicIndices }
}

/** A generated mesh data structure rejected an invalid triangulation. */
export class MeshingFailure extends Error {}

/**
 * Registers oriented mesh wires with trim classifier / 2D polygon classifier semantics.
 * The normalized polygon's tolerance rectangle is part of classification: a point
 * whose four corners straddle a frontier is OUT even when its center is inside.
 * @param {number[][][]} wires Oriented, unmerged pcurve samples for each wire.
 * @param {number[]} tolerance U/V tolerances.
 * @param {number[]} rangeU Adjusted U range.
 * @param {number[]} rangeV Adjusted V range.
 * @returns {(point: number[]) => number} inside (0) or outside (1).
 */
export function createMeshClassifier(wires, tolerance, rangeU, rangeV) {
    const classifiers = wires
        .filter((wire) => wire.length >= 2)
        .map((wire) => ({
            // The area keeps its sign where a short connection between two edges runs backwards. The sum of all turns does not:
            // the half turns at both ends of such a connection have the sign of a rounding error. A damaged wire that encloses
            // nothing has no direction, and only its turns can choose a side.
            positive: (PlanarGeometry.resolveDirection(wire) || wireAngle(wire)) >= 0,
            classify: createPolygonClassifier(wire, tolerance, rangeU, rangeV)
        }))
    return (point) => {
        for (const classifier of classifiers) {
            const state = classifier.classify(point)
            if (state === 0 || (classifier.positive ? state === -1 : state === 1)) {
                return 1
            }
        }
        return 0
    }
}

/**
 * Accumulates signed turns using signed angle between 2D vectors and its skipped opposite-vector rule.
 * @param {number[][]} wire Wire with edge occurrences in traversal order.
 * @returns {number} Value.
 */
function wireAngle(wire) {
    let first = wire[0]
    let second = wire[1]
    let angle = 0
    for (let index = 0; index < wire.length; index += 1) {
        const third = wire[(index + 2) % wire.length]
        const a = [second[0] - first[0], second[1] - first[1]]
        const b = [third[0] - second[0], third[1] - second[1]]
        const squareA = a[0] * a[0] + a[1] * a[1]
        const squareB = b[0] * b[0] + b[1] * b[1]
        if (squareA > 1e-18 && squareB > 1e-18) {
            const denominator = Math.sqrt(squareA) * Math.sqrt(squareB)
            const cosine = (a[0] * b[0] + a[1] * b[1]) / denominator
            const sine = (a[0] * b[1] - a[1] * b[0]) / denominator
            const turn =
                cosine > -Math.SQRT1_2 && cosine < Math.SQRT1_2
                    ? sine > 0
                        ? Math.acos(cosine)
                        : -Math.acos(cosine)
                    : cosine > 0
                      ? Math.asin(sine)
                      : sine > 0
                        ? Math.PI - Math.asin(sine)
                        : -Math.PI - Math.asin(sine)
            if (Math.abs(turn) > 1e-12 && Math.PI - Math.abs(turn) > 1e-12) {
                angle += turn
                first = second
            }
        }
        second = third
    }
    return Math.abs(angle) < 1e-12 ? 0 : angle
}

/**
 * Resolves frontier-link allocation order from topological edge and curve directions.
 *
 * The mesher registers each topological edge's segments in the supporting curve's parameter direction,
 * even when the material-side wire traverses that edge in reverse. Its packed frontier map then
 * processes links in that allocation order. Reconstructing the edge groups from their shared
 * topological endpoints preserves that ordering for any sampled trim loop.
 *
 * @param {object[]} edges Ordered topological edge descriptors.
 * @param {{position: number[], uv?: number[]}[]} orientedLoop Material-oriented boundary samples.
 * @returns {number[][]|null} Ordered oriented frontier pairs, or `null` when the topology cannot be reconstructed unambiguously.
 */
export function resolveCurveOrderedFrontierEdges(edges, orientedLoop) {
    const pointCount = orientedLoop?.length ?? 0
    if ((edges?.length ?? 0) === 0 || pointCount < 3) {
        return null
    }

    const topologicalVertexIndexes = []
    for (let pointIndex = 0; pointIndex < pointCount; pointIndex += 1) {
        const position = orientedLoop[pointIndex]?.position
        if (edges.some((edge) => PlanarGeometry.pointsEqual(position, edge?.start) || PlanarGeometry.pointsEqual(position, edge?.end))) {
            topologicalVertexIndexes.push(pointIndex)
        }
    }
    if (topologicalVertexIndexes.length !== edges.length) {
        return null
    }

    const usedEdgeIndexes = new Set()
    const groups = []
    for (let vertexOrder = 0; vertexOrder < topologicalVertexIndexes.length; vertexOrder += 1) {
        const startIndex = topologicalVertexIndexes[vertexOrder]
        const endIndex = topologicalVertexIndexes[(vertexOrder + 1) % topologicalVertexIndexes.length]
        const startPosition = orientedLoop[startIndex].position
        const endPosition = orientedLoop[endIndex].position
        const sourceEdgeIndex = edges.findIndex(
            (edge, edgeIndex) =>
                !usedEdgeIndexes.has(edgeIndex) &&
                ((PlanarGeometry.pointsEqual(startPosition, edge?.start) && PlanarGeometry.pointsEqual(endPosition, edge?.end)) ||
                    (PlanarGeometry.pointsEqual(startPosition, edge?.end) && PlanarGeometry.pointsEqual(endPosition, edge?.start)))
        )
        if (sourceEdgeIndex < 0) {
            return null
        }

        const edge = edges[sourceEdgeIndex]
        const followsTopologicalEdge = PlanarGeometry.pointsEqual(startPosition, edge.start) && PlanarGeometry.pointsEqual(endPosition, edge.end)
        const segments = []
        for (let pointIndex = startIndex; pointIndex !== endIndex; pointIndex = (pointIndex + 1) % pointCount) {
            segments.push([pointIndex, (pointIndex + 1) % pointCount])
            if (segments.length > pointCount) {
                return null
            }
        }
        if (segments.length === 0) {
            return null
        }

        usedEdgeIndexes.add(sourceEdgeIndex)
        groups.push({
            sourceEdgeIndex,
            followsTopologicalEdge,
            curveMatchesTopologicalEdge: edge.curveMatchesEdgeOrientation !== false,
            segments
        })
    }
    if (usedEdgeIndexes.size !== edges.length || groups.some((group) => group.followsTopologicalEdge !== groups[0].followsTopologicalEdge)) {
        return null
    }

    const followsTopologicalLoop = groups[0].followsTopologicalEdge
    groups.sort((left, right) =>
        followsTopologicalLoop ? left.sourceEdgeIndex - right.sourceEdgeIndex : right.sourceEdgeIndex - left.sourceEdgeIndex
    )
    return groups.flatMap((group) =>
        group.curveMatchesTopologicalEdge === group.followsTopologicalEdge ? group.segments : group.segments.slice().reverse()
    )
}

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

/** Finds the outer wire of a face and combines the frontiers of all its wires. */
export class MultiwireFrontier {
    /**
     * Selects the wire that encloses the largest part of the parameter plane.
     * @param {number[][][]} polygons Parameter polygon of every wire.
     * @returns {number} Index of the outer wire.
     */
    static selectOuterWire(polygons) {
        const areas = polygons.map((polygon) => Math.abs(PlanarGeometry.signedArea2D(polygon)))
        return areas.indexOf(LongLists.maximum(areas))
    }

    /**
     * Finds the period translation that puts a hole inside the outer wire.
     * @param {number[][]} hole Parameter polygon of the hole.
     * @param {number[][]} outer Parameter polygon of the outer wire.
     * @param {(number|null)[]} periods Period of each surface parameter, or null for an open parameter.
     * @returns {number[]|null} Translation in U and V, or null when the hole does not lie inside the outer wire.
     */
    static resolveHolePlacement(hole, outer, periods) {
        const [shiftsU, shiftsV] = periods.map((period, axis) => MultiwireFrontier.#listOverlappingShifts(hole, outer, axis, period))
        for (const shiftU of shiftsU) {
            for (const shiftV of shiftsV) {
                // A hole can touch the outer wire at single points. The majority of its samples decides.
                const inside = hole.filter(([u, v]) => PlanarGeometry.pointInsidePolygon([u + shiftU, v + shiftV], outer)).length
                if (inside * 2 > hole.length) {
                    return [shiftU, shiftV]
                }
            }
        }
        return null
    }

    /**
     * Lists the translations by whole periods with which a hole and the outer wire overlap along one parameter.
     * @param {number[][]} hole Parameter polygon of the hole.
     * @param {number[][]} outer Parameter polygon of the outer wire.
     * @param {number} axis Parameter to compare, 0 for U and 1 for V.
     * @param {number|null} period Period of this parameter, or null for an open parameter.
     * @returns {number[]} Translations in ascending order of their size.
     */
    static #listOverlappingShifts(hole, outer, axis, period) {
        if (!period) {
            return [0]
        }
        const [inner, bounds] = [hole, outer].map((polygon) => polygon.map((uv) => uv[axis]))
        const first = Math.ceil((LongLists.minimum(bounds) - LongLists.maximum(inner)) / period)
        const last = Math.floor((LongLists.maximum(bounds) - LongLists.minimum(inner)) / period)
        return Array.from({ length: Math.max(0, last - first + 1) }, (unused, index) => (first + index) * period).sort(
            (left, right) => Math.abs(left) - Math.abs(right) || left - right
        )
    }

    /**
     * Combines the frontiers of several wires. Mesh generation visits the outer wire first and then the holes in source order.
     * The links of each wire have the area that it encloses on their left. The material lies outside a hole,
     * so the links of a hole run in the opposite direction.
     * @param {{frontierLoop: object[], constraintEdges: number[][], boundaryConstraintEdges: number[][], edgePolygons: number[][], edgeParameters: number[][]}[]} wires Wire replays in source order.
     * @param {number} [outerIndex=-1] Position of the outer wire. Without it, all wires keep their own direction.
     * @returns {{frontierLoop: object[], constraintEdges: number[][], boundaryConstraintEdges: number[][], edgePolygons: number[][], edgeParameters: number[][]}} Common frontier with renumbered links.
     */
    static merge(wires, outerIndex = -1) {
        const outer = wires[outerIndex]
        const frontierLoop = []
        const constraintEdges = []
        const boundaryConstraintEdges = []
        const edgePolygons = []
        const edgeParameters = []
        for (const wire of MultiwireFrontier.outerFirst(wires, outerIndex)) {
            const offset = frontierLoop.length
            for (const sample of wire.frontierLoop) {
                frontierLoop.push(sample)
            }
            for (const [start, end] of wire.constraintEdges) {
                constraintEdges.push([start + offset, end + offset])
            }
            for (const [start, end] of wire.boundaryConstraintEdges) {
                boundaryConstraintEdges.push(outer && wire !== outer ? [end + offset, start + offset] : [start + offset, end + offset])
            }
            for (const polygon of wire.edgePolygons) {
                edgePolygons.push(polygon.map((node) => node + offset))
            }
            for (const parameters of wire.edgeParameters) {
                edgeParameters.push(parameters)
            }
        }
        return { frontierLoop, constraintEdges, boundaryConstraintEdges, edgePolygons, edgeParameters }
    }

    /**
     * Puts the outer wire before the holes.
     * @template T
     * @param {T[]} wires One entry for each wire in source order.
     * @param {number} outerIndex Position of the outer wire, or -1 to keep the source order.
     * @returns {T[]} Entries in the order in which mesh generation visits the wires.
     */
    static outerFirst(wires, outerIndex) {
        return outerIndex < 0 ? wires : [wires[outerIndex], ...wires.filter((wire, index) => index !== outerIndex)]
    }
}
