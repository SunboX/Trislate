import { ReplayNodeLinkIteration } from './replay-node-link-iterator.mjs'

/** Stores Delaunay mesh topology's ordered incident links for a privately owned graph. */
export class NodeLinkIncidence {
    // Endpoint slot `edge * 2 + side` of an unread vertex chains through #previous/#next. A previous
    // slot of 0 marks the head of a chain and ABSENT marks a slot that is not linked; 0 is never a slot
    // because link IDs start at 1. #head/#tail hold 0 for a vertex without an unread chain.
    static #ABSENT = -1

    /** @type {Map<number, number[]|null>} */
    #vertices = new Map()
    #head = new Int32Array(0)
    #tail = new Int32Array(0)
    #previous = new Int32Array(0)
    #next = new Int32Array(0)
    #published = false

    /**
     * Appends the two ends of a new edge in mesh link insertion order.
     * @param {number} first Zero-based start vertex.
     * @param {number} last Distinct zero-based end vertex.
     * @param {number} id Allocated link slot, possibly reused after mesh link removal.
     * @returns {void} Updates both endpoint chains.
     */
    appendPair(first, last, id) {
        const firstTail = this.#tail[first]
        const lastTail = this.#tail[last]
        const slot = id * 2
        // Both existing chains are still private and both slots were detached. No growth,
        // lookup or materialization is needed to append them. Keep the ordinary insertion
        // for a newly seen vertex, a previously read list or an out-of-range slot.
        if (
            firstTail > 0 &&
            lastTail > 0 &&
            first !== last &&
            this.#previous[slot] === NodeLinkIncidence.#ABSENT &&
            this.#previous[slot + 1] === NodeLinkIncidence.#ABSENT
        ) {
            this.#previous[slot] = firstTail
            this.#previous[slot + 1] = lastTail
            this.#next[firstTail] = slot
            this.#next[lastTail] = slot + 1
            this.#next[slot] = 0
            this.#next[slot + 1] = 0
            this.#tail[first] = slot
            this.#tail[last] = slot + 1
            return
        }
        this.append(first, id, 0)
        this.append(last, id, 1)
    }

    /**
     * Appends an endpoint in mesh link insertion order. Each active edge has two distinct slots and
     * the caller attaches a self-link once. A read list is an ordinary, independently mutable array.
     * @param {number} vertex Zero-based mesh vertex.
     * @param {number} edge Positive link ID, possibly recycled after removal.
     * @param {0|1} side First or last endpoint of this link.
     * @returns {void}
     */
    append(vertex, edge, side) {
        const slot = edge * 2 + side
        // A vertex with a chain tail has an unread list, so its presence needs no Map lookup.
        // Reads outside the typed arrays yield undefined and take the general path.
        const last = this.#tail[vertex]
        if (last > 0 && this.#previous[slot] === NodeLinkIncidence.#ABSENT) {
            this.#next[last] = slot
            this.#previous[slot] = last
            this.#next[slot] = 0
            this.#tail[vertex] = slot
            return
        }
        const list = this.#vertices.get(vertex)
        if (list) {
            if (!list.includes(edge)) {
                list.push(edge)
            }
            return
        }
        if (this.#published) {
            this.#vertices.set(vertex, [edge])
            return
        }
        if (!NodeLinkIncidence.#isChainable(vertex, slot)) {
            // Typed chains index only bounded nonnegative integers. Any other endpoint switches the whole
            // structure to its published list form, which keeps the same per-vertex order and contents.
            this.publish()
            this.append(vertex, edge, side)
            return
        }
        if (this.#isLinked(slot)) {
            return
        }
        this.#reserveSlot(slot)
        this.#reserveVertex(vertex)
        const tail = this.#tail[vertex]
        if (tail) {
            this.#next[tail] = slot
        } else {
            this.#vertices.set(vertex, null)
            this.#head[vertex] = slot
        }
        this.#previous[slot] = tail
        this.#next[slot] = 0
        this.#tail[vertex] = slot
    }

    /**
     * Unlinks an endpoint from its vertex, updating active ordered cleanup iterators. Readers
     * of the previous array keep that array after deletion, as in ReplayLinks.removeMeshNodeEdge.
     * @param {number} vertex Endpoint of the supplied link side.
     * @param {number} edge Positive link ID being released.
     * @param {0|1} side First or last endpoint as supplied to append.
     * @returns {void}
     */
    remove(vertex, edge, side) {
        const slot = edge * 2 + side
        if (this.#previous[slot] >= 0) {
            // Only an unread vertex has linked slots.
            ReplayNodeLinkIteration.removeTrackedLink(this, vertex, edge)
            this.#unlink(vertex, slot)
            return
        }
        const list = this.#vertices.get(vertex)
        if (list === undefined) {
            return
        }
        ReplayNodeLinkIteration.removeTrackedLink(this, vertex, edge)
        if (list) {
            const remaining = NodeLinkIncidence.without(list, edge)
            if (remaining.length) {
                this.#vertices.set(vertex, remaining)
            } else {
                this.#vertices.delete(vertex)
            }
        }
    }

    /**
     * Unchains one linked endpoint slot and forgets a vertex that has no link left.
     * @param {number} vertex Unread vertex owning the chain.
     * @param {number} slot Linked endpoint slot `edge * 2 + side`.
     * @returns {void}
     */
    #unlink(vertex, slot) {
        const previous = this.#previous[slot]
        const next = this.#next[slot]
        if (previous) {
            this.#next[previous] = next
        } else {
            this.#head[vertex] = next
        }
        if (next) {
            this.#previous[next] = previous
        } else {
            this.#tail[vertex] = previous
        }
        this.#previous[slot] = NodeLinkIncidence.#ABSENT
        if (!previous && !next) {
            this.#vertices.delete(vertex)
        }
    }

    /**
     * Copies the incident links of one vertex without materializing its list.
     * @param {number} vertex Zero-based vertex.
     * @returns {number[]} Ordered link IDs, independent of later changes; empty for an absent vertex.
     */
    linkIdsOf(vertex) {
        const edges = []
        let slot = this.#head[vertex]
        if (slot > 0) {
            for (; slot !== 0; slot = this.#next[slot]) {
                edges.push(slot >>> 1)
            }
            return edges
        }
        return this.#vertices.get(vertex)?.slice() ?? edges
    }

    /**
     * Finds the live link joining two vertices without a hash index, as both vertices list it.
     *
     * Two unread chains are followed in step, so the search ends with the shorter one; a vertex of high degree,
     * such as an auxiliary super node, costs no more than its neighbor.
     * @param {number} first One vertex.
     * @param {number} last Other vertex, equal to `first` for a self-link.
     * @param {{get: function(number): {firstNode: number, lastNode: number}}} links Links by ID, with the endpoints given to `append`.
     * @returns {number|undefined} ID of the joining link, or undefined when no link joins the vertices.
     */
    findLink(first, last, links) {
        let firstSlot = this.#head[first]
        let lastSlot = this.#head[last]
        if (firstSlot > 0 && lastSlot > 0) {
            const next = this.#next
            while (firstSlot !== 0 && lastSlot !== 0) {
                const firstLink = links.get(firstSlot >>> 1)
                if (((firstSlot & 1) === 0 ? firstLink.lastNode : firstLink.firstNode) === last) {
                    return firstSlot >>> 1
                }
                const lastLink = links.get(lastSlot >>> 1)
                if (((lastSlot & 1) === 0 ? lastLink.lastNode : lastLink.firstNode) === first) {
                    return lastSlot >>> 1
                }
                firstSlot = next[firstSlot]
                lastSlot = next[lastSlot]
            }
            return undefined
        }
        return this.#findListedLink(first, last, links)
    }

    /**
     * Finds the link joining two vertices when at least one of them has no unread chain.
     * @param {number} first One vertex.
     * @param {number} last Other vertex.
     * @param {{get: function(number): {firstNode: number, lastNode: number}}} links Links by ID.
     * @returns {number|undefined} ID of the joining link, or undefined when either vertex is absent or none joins them.
     */
    #findListedLink(first, last, links) {
        const firstList = this.#vertices.get(first)
        const lastList = this.#vertices.get(last)
        if (firstList === undefined || lastList === undefined) {
            return undefined
        }
        const list = firstList === null || (lastList !== null && lastList.length < firstList.length) ? lastList : firstList
        for (const id of list) {
            const link = links.get(id)
            if ((link.firstNode === first && link.lastNode === last) || (link.firstNode === last && link.lastNode === first)) {
                return id
            }
        }
        return undefined
    }

    /**
     * Copies every adjacency list into a new Map in vertex order without materializing unread vertices.
     * @returns {Map<number, number[]>} Independent vertex adjacency, equal to copying each `get` result.
     */
    copyToMap() {
        const copy = new Map()
        for (const [vertex, list] of this.#vertices) {
            if (list) {
                copy.set(vertex, list.slice())
                continue
            }
            const edges = []
            for (let slot = this.#head[vertex]; slot; slot = this.#next[slot]) {
                edges.push(Math.floor(slot / 2))
            }
            copy.set(vertex, edges)
        }
        return copy
    }

    /**
     * Reports whether an endpoint slot is currently chained to an unread vertex.
     * @param {number} slot Endpoint slot `edge * 2 + side`.
     * @returns {boolean} Whether the slot is linked.
     */
    #isLinked(slot) {
        return slot >= 0 && slot < this.#previous.length && Number.isInteger(slot) && this.#previous[slot] !== NodeLinkIncidence.#ABSENT
    }

    /**
     * Reports whether an endpoint fits the typed chains: integer vertex and slot inside fixed bounds.
     * Mesh node indices and link IDs of one face stay far below these bounds.
     * @param {number} vertex Mesh vertex.
     * @param {number} slot Endpoint slot `edge * 2 + side`.
     * @returns {boolean} Whether both values can index the typed arrays.
     */
    static #isChainable(vertex, slot) {
        return vertex >= 0 && vertex < 2 ** 26 && slot >= 0 && slot < 2 ** 27 && Number.isInteger(vertex) && Number.isInteger(slot)
    }

    /**
     * Grows the slot chains to hold one endpoint slot; new slots start unlinked.
     * @param {number} slot Endpoint slot about to be linked.
     * @returns {void}
     */
    #reserveSlot(slot) {
        const length = this.#previous.length
        if (slot < length) {
            return
        }
        const capacity = Math.max(slot + 1, length * 2, 64)
        const previous = new Int32Array(capacity)
        previous.set(this.#previous)
        previous.fill(NodeLinkIncidence.#ABSENT, length)
        const next = new Int32Array(capacity)
        next.set(this.#next)
        this.#previous = previous
        this.#next = next
    }

    /**
     * Grows the per-vertex chain ends to hold one vertex; new vertices start without a chain.
     * @param {number} vertex Vertex about to receive an endpoint.
     * @returns {void}
     */
    #reserveVertex(vertex) {
        const length = this.#head.length
        if (vertex < length) {
            return
        }
        const capacity = Math.max(vertex + 1, length * 2, 64)
        const head = new Int32Array(capacity)
        head.set(this.#head)
        const tail = new Int32Array(capacity)
        tail.set(this.#tail)
        this.#head = head
        this.#tail = tail
    }

    /**
     * Copies an incidence list without one link, leaving the source untouched for iterators that still read it.
     *
     * The result equals `list.filter((entry) => entry !== edge)`: strict comparison, source order, absent
     * slots dropped. The copy starts at the source's size, so no growth block is reserved for it.
     *
     * @param {Array<number|string>} list Ordered incident links of one vertex. It is not modified.
     * @param {number|string} edge Link to leave out, wherever it occurs.
     * @returns {Array<number|string>} New dense array owned by the caller.
     */
    static without(list, edge) {
        const remaining = list.slice()
        let kept = 0
        for (let index = 0; index < remaining.length; index++) {
            const entry = remaining[index]
            // `filter` visits present slots only; a stored `undefined` is present, a hole is not.
            if (entry === edge || (entry === undefined && !(index in remaining))) {
                continue
            }
            if (kept !== index) {
                remaining[kept] = entry
            }
            kept++
        }
        remaining.length = kept
        return remaining
    }

    /**
     * Materializes this vertex on first read. Its array then owns the list, including any direct
     * edits and retained iterators. Other vertices continue using their own physical endpoint slots.
     * @param {number} vertex Zero-based vertex.
     * @returns {number[]|undefined} Ordered incident links, or undefined for an absent vertex.
     */
    get(vertex) {
        const list = this.#vertices.get(vertex)
        if (list !== null) {
            return list
        }
        const edges = []
        for (let slot = this.#head[vertex]; slot; slot = this.#next[slot]) {
            edges.push(Math.floor(slot / 2))
            this.#previous[slot] = NodeLinkIncidence.#ABSENT
        }
        this.#head[vertex] = 0
        this.#tail[vertex] = 0
        this.#vertices.set(vertex, edges)
        return edges
    }

    /**
     * Publishes the ordinary mutable Map and its live arrays before the graph escapes. Existing
     * vertex order and previously returned arrays survive. Repeated publication returns the same map.
     * @returns {Map<number, number[]>} Graph-owned writable vertex adjacency.
     */
    publish() {
        if (!this.#published) {
            for (const vertex of this.#vertices.keys()) {
                this.get(vertex)
            }
            this.#published = true
            this.#head = new Int32Array(0)
            this.#tail = new Int32Array(0)
            this.#previous = new Int32Array(0)
            this.#next = new Int32Array(0)
        }
        return this.#vertices
    }

    /**
     * Returns the current number of vertices with incident links.
     * @returns {number} Number of live adjacency lists.
     */
    get size() {
        return this.#vertices.size
    }

    /**
     * Checks membership without materializing the links.
     * @param {number} vertex Zero-based vertex.
     * @returns {boolean} Whether the vertex has a live list.
     */
    has(vertex) {
        return this.#vertices.has(vertex)
    }

    /**
     * Iterates vertex keys in Map insertion order, including delete-and-reappend moves.
     * @returns {MapIterator<number>} Live vertex iterator.
     */
    keys() {
        return this.#vertices.keys()
    }

    /**
     * Reads adjacency lists as the iterator reaches each vertex.
     * @yields {[number, number[]]} Vertex and its current incidence list.
     */
    *entries() {
        for (const vertex of this.#vertices.keys()) {
            yield [vertex, this.get(vertex)]
        }
    }

    /**
     * Iterates the actual lists, including subsequent array appends.
     * @yields {number[]} Live incident links in vertex insertion order.
     */
    *values() {
        for (const vertex of this.#vertices.keys()) {
            yield this.get(vertex)
        }
    }

    /**
     * Iterates vertices and lists in Map order.
     * @returns {IterableIterator<[number, number[]]>} Live adjacency entries.
     */
    [Symbol.iterator]() {
        return this.entries()
    }

    /**
     * Visits each current list with ordinary Map order under deletion or insertion by the callback.
     * @param {function(number[], number, NodeLinkIncidence): void} visit Callback receiving links, vertex and collection.
     * @param {unknown} [receiver] Optional callback receiver.
     * @returns {void}
     */
    forEach(visit, receiver) {
        for (const [vertex, links] of this) {
            visit.call(receiver, links, vertex, this)
        }
    }
}
