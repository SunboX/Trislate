import { ElementDomain } from './element-domain.mjs'
import { PackedMap } from './packed-map.mjs'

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
