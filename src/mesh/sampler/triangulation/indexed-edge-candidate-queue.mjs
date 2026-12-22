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
