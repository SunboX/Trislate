import { ElementDomain } from './element-domain.mjs'
import { PackedMap } from './packed-tables.mjs'

/** Exports ordered replay domain order and diagnostic link data. */
export class ReplayStateExport {
    // Reusable export buffers. Only their exact-length slices leave the class.
    /** @type {number[]} */
    static #indexScratch = []
    /** @type {number[]} */
    static #orderScratch = []

    /**
     * Checks the two indexed edge slots read by triangle node lookup.
     * Mesh link removal drops domain membership while the edge endpoints remain readable until substitution.
     * @param {object} replayState Mesh with indexed link storage.
     * @param {object} triangle Oriented triangle with three edge IDs.
     * @returns {boolean} Whether all three triangle vertices can be recovered.
     */
    static hasReplayTriangleNodeSlots(replayState, triangle) {
        return Boolean(replayState.links.get(triangle.edgeIds[0]) && replayState.links.get(triangle.edgeIds[2]))
    }

    /**
     * Resolves a triangle's three nodes from its oriented links.
     *
     * @param {{links: Map<number, {firstNode: number, lastNode: number}>, triangles: Map<number, {edgeIds: number[], edgeOrientations: boolean[]}>}} replayState Current replay mesh state.
     * @param {{edgeIds: number[], edgeOrientations: boolean[]}} triangle Replay-state triangle.
     * @param {number[]|null} [indices=null] Optional destination for the ordered node indices.
     * @returns {number[]|null} The destination or a new triplet. A missing link returns null and leaves the destination unchanged.
     * @internal
     */
    static resolveTriangleNodes(replayState, triangle, indices = null) {
        const firstLink = replayState.links.get(triangle.edgeIds[0])
        const lastLink = replayState.links.get(triangle.edgeIds[2])
        if (!firstLink || !lastLink) {
            return null
        }

        const first = triangle.edgeOrientations[0] ? firstLink.firstNode : firstLink.lastNode
        const second = triangle.edgeOrientations[0] ? firstLink.lastNode : firstLink.firstNode
        const third = triangle.edgeOrientations[2] ? lastLink.firstNode : lastLink.lastNode
        if (indices) {
            indices.push(first, second, third)
            return indices
        }
        return [first, second, third]
    }

    /**
     * Resolves a live triangle's nodes by ID without exposing its record in the domain page.
     * @param {object} replayState Current mesh with its indexed links and element storage.
     * @param {number} triangleId Element ID.
     * @returns {number[]|null} New node triplet, or null when the element is not live or a link slot is absent.
     */
    static resolveElementNodes(replayState, triangleId) {
        const domain = replayState.triangles
        const page = domain instanceof ElementDomain ? domain.page(triangleId) : null
        if (!page) {
            const triangle = domain.get(triangleId)
            return triangle ? ReplayStateExport.resolveTriangleNodes(replayState, triangle) : null
        }
        const offset = (triangleId & 63) * 3
        const firstInfo = page[offset]
        const lastInfo = page[offset + 2]
        const firstLink = replayState.links.get(Math.abs(firstInfo))
        const lastLink = replayState.links.get(Math.abs(lastInfo))
        if (!firstLink || !lastLink) {
            return null
        }
        return [
            firstInfo > 0 ? firstLink.firstNode : firstLink.lastNode,
            firstInfo > 0 ? firstLink.lastNode : firstLink.firstNode,
            lastInfo > 0 ? lastLink.firstNode : lastLink.lastNode
        ]
    }

    /**
     * Exports the live replay-state triangles as node triplets.
     *
     * @param {object} replayState Current replay mesh state.
     * @returns {number[][]} Live triangle node triplets.
     * @internal
     */
    static exportTriangles(replayState) {
        return ReplayStateExport.exportTriangulation(replayState).triangles
    }

    /**
     * Exports the live replay-state triangles plus their persistent triangle ids.
     *
     * The geometry kernel keeps triangle element ids stable across deletions, and later domain iteration walks
     * the surviving ids rather than compacting them to the current triangle-array order. Preserving the
     * replay-state ids alongside the exported node triplets gives the JS parity path access to the same
     * element lineage.
     *
     * @param {object} replayState Current replay mesh state.
     * @returns {{triangles: number[][], triangleOrders: number[]}} Live triangle node triplets plus one-based triangle ids.
     * @internal
     */
    static exportTriangulation(replayState) {
        const triangles = []
        const triangleOrders = ReplayStateExport.#collectDomain(replayState, triangles, null)
        return { triangles, triangleOrders }
    }

    /**
     * Snapshots the flat index stream consumed by registered node insertion and deflection control.
     * @param {object} replayState Current mesh with oriented triangles and indexed links.
     * @returns {{indices: number[], triangleOrders: number[]}} Independently owned flat indices and the persistent ID for each valid triangle.
     */
    static exportFlatTriangulation(replayState) {
        if (replayState.triangles instanceof ElementDomain) {
            return ReplayStateExport.#exportElementDomainFlat(replayState, replayState.triangles)
        }
        const indices = []
        const triangleOrders = ReplayStateExport.#collectDomain(replayState, null, indices)
        return { indices, triangleOrders }
    }

    /**
     * Exports a completed Watson boundary when repair can only discard external and auxiliary elements.
     *
     * Frontier adjustment removes negative frontier incidences, then remeshes empty
     * frontier links. Its cleanupMesh only peels triangles on free non-frontier links. If every
     * frontier keeps one positive incidence and every surviving interior link still has two,
     * neither operation can change the survivors. auxiliary element removal discards the super vertices.
     * Removing elements only clears packed membership bits and drops empty blocks, preserving the
     * traversal order of all other IDs. This test is independent of wire count or convexity.
     *
     * @param {import('./types.mjs').ReplayMesh} state Unpublished mesh just after boundary insertion.
     * @param {number} firstSuperIndex First auxiliary node index.
     * @returns {{indices: number[], triangleOrders: number[]}|null} Final node and ID streams in the solver
     *     domain order, or null when the normal repair pass must run. The graph remains unchanged.
     */
    static exportClosedBoundary(state, firstSuperIndex) {
        const domain = state.triangles
        if (!(domain instanceof ElementDomain) || domain.published || state.fixedEdgeKeys?.size) {
            return null
        }
        const kept = new Uint8Array(state.nextLinkId)
        const indices = ReplayStateExport.#indexScratch
        const orders = ReplayStateExport.#orderScratch
        let valid = true
        let indexCount = 0
        let orderCount = 0
        domain.forEachId((triangleId, page, offset) => {
            if (!valid || !page) {
                valid = false
                return
            }
            const a = page[offset]
            const b = page[offset + 1]
            const c = page[offset + 2]
            const first = state.links.get(Math.abs(a))
            const second = state.links.get(Math.abs(b))
            const third = state.links.get(Math.abs(c))
            // A remeshed polygon can still refer to deleted or substituted indexed slots.
            // Verify live, distinct links with reciprocal adjacency before trusting signs.
            if (
                !first ||
                !second ||
                !third ||
                first === second ||
                second === third ||
                third === first ||
                first.deleted ||
                second.deleted ||
                third.deleted ||
                !first.triangleIds.includes(triangleId) ||
                !second.triangleIds.includes(triangleId) ||
                !third.triangleIds.includes(triangleId)
            ) {
                valid = false
                return
            }
            if ((a < 0 && first.frontier) || (b < 0 && second.frontier) || (c < 0 && third.frontier)) {
                return
            }
            // Triangle node lookup uses the first and last link.
            const i = a > 0 ? first.firstNode : first.lastNode
            const j = a > 0 ? first.lastNode : first.firstNode
            const k = c > 0 ? third.firstNode : third.lastNode
            if (i >= firstSuperIndex || j >= firstSuperIndex || k >= firstSuperIndex) {
                return
            }
            kept[first.id]++
            kept[second.id]++
            kept[third.id]++
            indices[indexCount++] = i
            indices[indexCount++] = j
            indices[indexCount++] = k
            orders[orderCount++] = triangleId
        })
        if (!valid) {
            return null
        }
        for (let id = 1; id < state.nextLinkId; id++) {
            const link = state.links.get(id)
            if (!link || link.deleted) {
                continue
            }
            // Adjacent triangle index pair has at most two incident elements. On a frontier at
            // most one can oppose the retained triangle and the first pass removes it.
            if (link.fixed || link.triangleIds.length > 2 || (link.frontier ? kept[id] !== 1 : kept[id] === 1)) {
                return null
            }
        }
        return { indices: indices.slice(0, indexCount), triangleOrders: orders.slice(0, orderCount) }
    }

    /**
     * Exports an element domain as flat node indices and IDs, each copied once at its final length.
     *
     * The walk writes into two module-owned scratch arrays that keep their capacity between exports,
     * then slices exact copies, so a repeated export leaves no discarded growth blocks. The values and
     * their order are those of `#collectElementDomain`; the walk calls nothing that exports again.
     * @param {object} replayState Current mesh with its indexed links.
     * @param {ElementDomain} domain The state's element domain.
     * @returns {{indices: number[], triangleOrders: number[]}} Independently owned flat indices and element IDs.
     */
    static #exportElementDomainFlat(replayState, domain) {
        const links = replayState.links
        const indices = ReplayStateExport.#indexScratch
        const orders = ReplayStateExport.#orderScratch
        let indexCount = 0
        let orderCount = 0
        domain.forEachId((triangleId, page, offset) => {
            let first
            let second
            let third
            if (page) {
                const firstInfo = page[offset]
                const lastInfo = page[offset + 2]
                const firstLink = links.get(Math.abs(firstInfo))
                const lastLink = links.get(Math.abs(lastInfo))
                if (!firstLink || !lastLink) {
                    return
                }
                first = firstInfo > 0 ? firstLink.firstNode : firstLink.lastNode
                second = firstInfo > 0 ? firstLink.lastNode : firstLink.firstNode
                third = lastInfo > 0 ? lastLink.firstNode : lastLink.lastNode
            } else {
                const nodes = ReplayStateExport.resolveTriangleNodes(replayState, domain.get(triangleId))
                if (!nodes) {
                    return
                }
                first = nodes[0]
                second = nodes[1]
                third = nodes[2]
            }
            indices[indexCount++] = first
            indices[indexCount++] = second
            indices[indexCount++] = third
            orders[orderCount++] = triangleId
        })
        return { indices: indices.slice(0, indexCount), triangleOrders: orders.slice(0, orderCount) }
    }

    /**
     * Visits active triangle set in packed-map order, resolving each oriented element's indexed links once.
     * @param {object} replayState Current mesh with its link and triangle maps.
     * @param {number[][]|null} triangles Destination for node triplets when the caller requests nested geometry.
     * @param {number[]|null} indices Destination for the flat node stream when the caller requests contiguous indices.
     * @returns {number[]} IDs aligned with the successfully exported triangles.
     */
    static #collectDomain(replayState, triangles, indices) {
        const triangleOrders = []
        const source = replayState.triangles
        if (source instanceof ElementDomain) {
            ReplayStateExport.#collectElementDomain(replayState, source, triangles, indices, triangleOrders)
            return triangleOrders
        }
        const domain = source instanceof PackedMap ? source : new PackedMap(source)
        domain.forEachInBucketOrder((triangle, triangleId) => {
            const nodes = indices
                ? ReplayStateExport.resolveTriangleNodes(replayState, triangle, indices)
                : ReplayStateExport.resolveTriangleNodes(replayState, triangle)
            if (nodes) {
                if (triangles) {
                    triangles.push(nodes)
                } else if (nodes !== indices) {
                    // A diagnostic node reader may return its own triplet.
                    indices.push(nodes[0], nodes[1], nodes[2])
                }
                triangleOrders.push(triangleId)
            }
        })
        return triangleOrders
    }

    /**
     * Exports an element domain in traversal order, reading elements still held as signed links from their page.
     *
     * Both page triplets and records use signed links. The absolute value gives the edge
     * ID and a positive sign is the forward orientation. Skipping the record keeps the domain private.
     * @param {object} replayState Current mesh with its indexed links.
     * @param {ElementDomain} domain The state's element domain.
     * @param {number[][]|null} triangles Destination for node triplets when the caller requests nested geometry.
     * @param {number[]|null} indices Destination for the flat node stream when the caller requests contiguous indices.
     * @param {number[]} triangleOrders Destination for the IDs of the exported elements.
     * @returns {void}
     */
    static #collectElementDomain(replayState, domain, triangles, indices, triangleOrders) {
        const links = replayState.links
        domain.forEachId((triangleId, page, offset) => {
            if (!page) {
                const nodes = ReplayStateExport.resolveTriangleNodes(replayState, domain.get(triangleId), indices)
                if (nodes) {
                    if (triangles) {
                        triangles.push(nodes)
                    } else if (nodes !== indices) {
                        indices.push(nodes[0], nodes[1], nodes[2])
                    }
                    triangleOrders.push(triangleId)
                }
                return
            }
            const firstInfo = page[offset]
            const lastInfo = page[offset + 2]
            const firstLink = links.get(Math.abs(firstInfo))
            const lastLink = links.get(Math.abs(lastInfo))
            if (!firstLink || !lastLink) {
                return
            }
            const first = firstInfo > 0 ? firstLink.firstNode : firstLink.lastNode
            const second = firstInfo > 0 ? firstLink.lastNode : firstLink.firstNode
            const third = lastInfo > 0 ? lastLink.firstNode : lastLink.lastNode
            if (triangles) {
                triangles.push([first, second, third])
            } else {
                indices.push(first, second, third)
            }
            triangleOrders.push(triangleId)
        })
    }

    /**
     * Orders live replay-state entries like packed integer set iterator.
     *
     * The solver stores domain triangle ids in 32-id packed nodes, hashes those nodes across a prime bucket
     * count, walks buckets in ascending order, and walks each bucket chain newest-first. Replaying that
     * order keeps exported JS triangulations aligned with active triangle set snapshots.
     *
     * @param {[number, object][]} triangleEntries Live replay-state triangle entries.
     * @param {object[]} entries Entries used by the operation.
     * @returns {[number, object][]} Entries ordered by packed-map iteration.
     * @internal
     */
    static orderEntriesByPackedMap(entries) {
        const domain = entries instanceof PackedMap ? entries : new PackedMap(entries ?? [])
        return domain.computedEntries()
    }

    /**
     * Resolves the next positive element order without a JavaScript argument-count limit.
     * Triangle insertion allocates integer IDs independently of the size of its domain.
     * @param {number[]} triangleOrders Existing element orders.
     * @returns {number} One greater than the largest nonnegative order.
     */
    static resolveNextTriangleOrder(triangleOrders) {
        let largest = 0
        for (const order of triangleOrders) {
            largest = Math.max(largest, order)
        }
        return largest + 1
    }

    /**
     * Tests a registered node's incidence in the live domain before Delaunay vertex insertion retries its ID.
     * @param {object} state Current replay mesh.
     * @param {number} nodeIndex Registered node ID.
     * @returns {boolean} Whether any incident live link still carries a live element.
     */
    static isRegisteredNodeActive(state, nodeIndex) {
        for (const linkId of state.nodeLinks.get(nodeIndex) ?? []) {
            if (!state.links.has(linkId)) {
                continue
            }
            const link = state.links.get(linkId)
            if (link.triangleIds.some((id) => state.triangles.has(id))) {
                return true
            }
        }
        return false
    }
}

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
