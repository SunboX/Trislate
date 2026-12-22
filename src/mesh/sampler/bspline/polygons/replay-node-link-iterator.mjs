/** Coordinates live link removal with iteration around replay nodes. */
export class ReplayNodeLinkIteration {
    // Linked list iterators keep their current node while cleanLink removes
    // nodes from the live list. The incremental allocator retains removed nodes,
    // so an iterator can still follow their original next pointer.
    static #activeLists = new WeakMap()
    // Number of tracked adjacencies. Link removal outside a polygon cleanup skips the lookup while it is zero.
    static #activeCount = 0

    /**
     * Starts tracking mutable adjacency lists during one polygon cleanup.
     * @param {unknown} nodeLinks Node links used by the operation.
     * @returns {void}
     */
    static beginLinkIteration(nodeLinks) {
        if (!ReplayNodeLinkIteration.#activeLists.has(nodeLinks)) {
            ReplayNodeLinkIteration.#activeCount++
        }
        ReplayNodeLinkIteration.#activeLists.set(nodeLinks, new Map())
    }

    /**
     * Releases the temporary adjacency-list state after polygon cleanup.
     * @param {unknown} nodeLinks Node links used by the operation.
     * @returns {void}
     */
    static endLinkIteration(nodeLinks) {
        if (ReplayNodeLinkIteration.#activeLists.delete(nodeLinks)) {
            ReplayNodeLinkIteration.#activeCount--
        }
    }

    /**
     * Unlinks one node from an already materialized ordered adjacency list.
     * Removed nodes retain their next pointer for iterators currently on them.
     * @param {Map<number, number[]>} nodeLinks Replay node adjacency.
     * @param {number} vertex Node whose adjacency list changed.
     * @param {number} linkId Removed link identifier.
     * @returns {void}
     */
    static removeTrackedLink(nodeLinks, vertex, linkId) {
        if (ReplayNodeLinkIteration.#activeCount === 0) {
            return
        }
        const list = ReplayNodeLinkIteration.#activeLists.get(nodeLinks)?.get(vertex)
        if (!list) {
            return
        }
        let previous = null
        let node = list.head
        while (node && node.id !== linkId) {
            previous = node
            node = node.next
        }
        if (!node) {
            return
        }
        if (previous) {
            previous.next = node.next
        } else {
            list.head = node.next
        }
    }

    /**
     * Iterates an adjacency list with linked-list removal semantics.
     * Lists are materialized lazily, after any earlier deletions at that vertex.
     * @param {Map<number, number[]>} nodeLinks Replay node adjacency.
     * @param {number} vertex Node whose links will be visited.
     * @returns {IterableIterator<number>} Link IDs in iterator order.
     */
    static *iterateLinks(nodeLinks, vertex) {
        const lists = ReplayNodeLinkIteration.#activeLists.get(nodeLinks)
        if (!lists) {
            yield* nodeLinks.get(vertex) ?? []
            return
        }

        let list = lists.get(vertex)
        if (!list) {
            list = { head: null }
            let tail = null
            for (const id of nodeLinks.get(vertex) ?? []) {
                const node = { id, next: null }
                if (tail) {
                    tail.next = node
                } else {
                    list.head = node
                }
                tail = node
            }
            lists.set(vertex, list)
        }
        for (let node = list.head; node; node = node.next) {
            yield node.id
        }
    }
}
