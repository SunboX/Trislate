import { PcurveWireOrder } from '../../../mesh/sampler/pcurves/wire-order.mjs'
import { WorkingPoint } from '../../../mesh/sampler/geometry/working-point.mjs'

/** Splits planar wires at graph branches or removed segments. */
export class PlanarWireGraph {
    /**
     * Splits planar wires at branch vertices with wire loop detection and
     * Wire loop repair traversal. Edge identities, rather than coincident
     * coordinates, determine connectivity after an intersection repair.
     *
     * @param {object} bound Face bound with ordered edge descriptors.
     * @param {(edge: object) => boolean} [isSmallEdge] Midpoint/tolerance small-edge predicate.
     * @param {number} [sourceScale] Working units per document unit for untransferred endpoint coordinates.
     * @returns {object[]} Original bound or the loop/open-chain decomposition.
     */
    static splitWireAtBranches(bound, isSmallEdge = (edge) => Boolean(edge.small), sourceScale) {
        const edges = bound.edges ?? []
        if (edges.length < 2 || edges.some((edge) => edge.startVertexId == null || edge.endVertexId == null)) {
            return [bound]
        }
        const adjacency = new Map()
        const branchVertices = new Set()
        const multiplicity = new Map()
        for (const edge of edges) {
            multiplicity.set(edge.id, (multiplicity.get(edge.id) ?? 0) + 1)
        }
        const smallEdges = new Set(edges.filter((edge) => edge.degenerated || edge.startVertexId === edge.endVertexId && isSmallEdge(edge)).map((edge) => edge.id))
        const seamEdges = new Set([...multiplicity].filter(([_id, count]) => count > 1).map(([id]) => id))
        for (const edge of edges) {
            for (const vertex of [edge.startVertexId, edge.endVertexId]) {
                const incident = adjacency.get(vertex) ?? []
                incident.push(edge)
                adjacency.set(vertex, incident)
                if (incident.filter((candidate) => !smallEdges.has(candidate.id) && !seamEdges.has(candidate.id)).length > 2) {
                    branchVertices.add(vertex)
                }
            }
        }
        if (branchVertices.size === 0) {
            return [bound]
        }
        const used = new Set()
        const closed = []
        const open = []
        for (const vertex of branchVertices) {
            for (const edge of adjacency.get(vertex)) {
                if (used.has(edge.id)) {
                    continue
                }
                const chain = []
                PlanarWireGraph.#appendEdge(chain, edge, used, seamEdges)
                let currentVertex = vertex
                let currentEdge = edge
                while (true) {
                    const nextVertex = currentEdge.startVertexId === currentVertex
                        ? currentEdge.endVertexId
                        : currentEdge.startVertexId
                    if (nextVertex === currentVertex && !smallEdges.has(currentEdge.id) || nextVertex !== currentVertex && branchVertices.has(nextVertex)) {
                        break
                    }
                    const nextEdge = adjacency.get(nextVertex)?.find((candidate) => !used.has(candidate.id))
                    if (!nextEdge) {
                        break
                    }
                    PlanarWireGraph.#appendEdge(chain, nextEdge, used, seamEdges)
                    currentVertex = nextVertex
                    currentEdge = nextEdge
                }
                if (chain.length === 1 && smallEdges.has(chain[0].id)) {
                    continue
                }
                const endpoints = PlanarWireGraph.#findChainEndpoints(chain)
                if (endpoints[0] === endpoints[1]) {
                    closed.push(PlanarWireGraph.#reorderConnectedWire(chain, sourceScale))
                } else {
                    open.push(chain)
                }
            }
        }
        if (open.length === 1) {
            closed.push(open[0])
        } else {
            // The solver first joins paths having both endpoints in common, then joins
            // paths having one common endpoint only when at least three remain.
            for (let index = 0; index < open.length; index += 1) {
                const endpoints = PlanarWireGraph.#findChainEndpoints(open[index])
                for (let other = index + 1; other < open.length; other += 1) {
                    const otherEndpoints = PlanarWireGraph.#findChainEndpoints(open[other])
                    if (endpoints.every((vertex) => otherEndpoints.includes(vertex))) {
                        closed.push(PlanarWireGraph.#reorderConnectedWire([...open[index], ...open[other]], sourceScale))
                        open.splice(other, 1)
                        open.splice(index, 1)
                        index -= 1
                        break
                    }
                }
            }
            if (open.length < 3) {
                closed.push(...open)
            } else {
                for (let index = 0; index < open.length; index += 1) {
                    let chain = open[index]
                    let endpoints = PlanarWireGraph.#findChainEndpoints(chain)
                    for (let other = index + 1; other < open.length; other += 1) {
                        if (PlanarWireGraph.#findChainEndpoints(open[other]).some((vertex) => endpoints.includes(vertex))) {
                            chain = PlanarWireGraph.#reorderConnectedWire([...chain, ...open[other]], sourceScale)
                            endpoints = PlanarWireGraph.#findChainEndpoints(chain)
                            open.splice(other, 1)
                            other -= 1
                        }
                    }
                    closed.push(chain)
                }
            }
        }
        return closed.length ? closed.map((chain) => ({ ...bound, edges: chain })) : [bound]
    }

    /**
     * Applies face repair's directed wire splitting pass after a segment was removed.
     * The solver appends a path when it closes or its directed continuation fails. A
     * path that consumes the complete input without either event is not emitted.
     *
     * @param {object} bound Repaired face bound.
     * @param {(first: object, last: object) => boolean} isClosed2d Pcurve closure predicate.
     * @returns {object[]} Emitted connected wires.
     */
    static splitWireAfterRemovedSegments(bound, isClosed2d) {
        const edges = bound.edges ?? []
        const used = new Set()
        const wires = []
        for (let index = 0; index < edges.length; index += 1) {
            if (used.has(index)) {
                continue
            }
            const first = edges[index]
            const chain = [first]
            used.add(index)
            let last = first
            for (let step = 1; step < edges.length; step += 1) {
                const nextIndex = edges.findIndex((edge, candidate) => candidate >= 1 && !used.has(candidate) && edge.startVertexId === last.endVertexId)
                if (nextIndex === -1) {
                    wires.push({ ...bound, edges: chain })
                    break
                }
                last = edges[nextIndex]
                chain.push(last)
                used.add(nextIndex)
                if (last.endVertexId === first.startVertexId && isClosed2d(first, last)) {
                    wires.push({ ...bound, edges: chain })
                    break
                }
            }
            if (used.size === edges.length) {
                break
            }
        }
        return wires
    }

    /**
     * Appends one topological edge and its second seam occurrence.
     * @param {unknown[]} chain Ordered samples and parameter range for one edge occurrence.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `id`.
     * @param {Set<unknown>} used Used used by the operation.
     * @param {Set<unknown>} seamEdges Seam edges used by the operation.
     * @returns {void}
     */
    static #appendEdge(chain, edge, used, seamEdges) {
        chain.push(edge)
        if (seamEdges.has(edge.id)) {
            chain.push(PlanarWireGraph.#reverseEdge(edge))
        }
        used.add(edge.id)
    }

    /**
     * Finds the two singly used vertices of a connected chain, or its shared closure vertex.
     * @param {object[]} edges Edges used by the operation.
     * @returns {unknown} Value produced by the current chain endpoints.
     */
    static #findChainEndpoints(edges) {
        const uses = new Map()
        for (const edge of edges) {
            for (const vertex of [edge.startVertexId, edge.endVertexId]) {
                uses.set(vertex, (uses.get(vertex) ?? 0) + 1)
            }
        }
        const endpoints = [...uses].filter(([_vertex, count]) => count === 1).map(([vertex]) => vertex)
        return endpoints.length >= 2 ? endpoints : [edges[0].startVertexId, edges[0].startVertexId]
    }

    /**
     * Applies wire loop repair's wire reordering on the collected occurrences.
     * @param {object[]} edges Edges used by the operation.
     * @param {number|undefined} sourceScale Source scale used by the operation.
     * @returns {unknown} Value produced by the current operation.
     */
    static #reorderConnectedWire(edges, sourceScale) {
        // Wire intersection repair supplies physical coordinates. Earlier graph splits still
        // carry document coordinates and may have retained a healed working vertex.
        const order = PcurveWireOrder.resolveSpatialWireOrder(
            edges.map((edge) => PlanarWireGraph.#workingVertex(edge.start, sourceScale)),
            edges.map((edge) => PlanarWireGraph.#workingVertex(edge.end, sourceScale))
        )
        if (order.length !== edges.length) {
            return edges
        }
        return order.map((index) => (index > 0 ? edges[index - 1] : PlanarWireGraph.#reverseEdge(edges[-index - 1])))
    }

    /**
     * Returns the wire order check vertex in the transfer's working length unit.
     * @param {number[]} point XYZ position in document coordinates, possibly with a retained working point.
     * @param {number|undefined} scale Document-to-working length factor. An undefined factor uses document coordinates.
     * @returns {number[]} XYZ coordinates in the space used by wire order check.
     */
    static #workingVertex(point, scale) {
        if (scale === undefined) {
            return point
        }
        // Reuse the working-space vertex when it is available. Rescaling the
        // document point can introduce a second rounding step before wire order check.
        return WorkingPoint.read(point, scale) ?? (scale === 1 ? point : point.map((value) => value * scale))
    }

    /**
     * Reverses the topological occurrence without changing the underlying curve.
     * @param {object} edge Topological edge occurrence, including its retained orientation and curve with `vertexTolerances`, `transferredVertexTolerances`, `sameSense`.
     * @returns {object} Value.
     */
    static #reverseEdge(edge) {
        return {
            ...edge,
            sameSense: !edge.sameSense,
            curveMatchesEdgeOrientation: !edge.curveMatchesEdgeOrientation,
            startVertexId: edge.endVertexId,
            endVertexId: edge.startVertexId,
            start: edge.end,
            end: edge.start,
            ...(edge.vertexTolerances ? { vertexTolerances: edge.vertexTolerances.toReversed() } : {}),
            ...(edge.transferredVertexTolerances ? { transferredVertexTolerances: edge.transferredVertexTolerances.toReversed() } : {})
        }
    }
}
