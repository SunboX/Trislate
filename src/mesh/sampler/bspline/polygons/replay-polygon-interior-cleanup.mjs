import { ReplayNodeLinkIteration } from './replay-node-link-iterator.mjs'
import { ReplayPolygonPredicates } from './simple-polygon-predicates.mjs'
import { ReplayLinks } from './link-replay.mjs'

/** Removes replay triangles inside a polygon and along links that cross its boundary. */
export class ReplayPolygonCleanup {
    static #PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9
    static #SQUARED_COINCIDENCE_TOLERANCE = ReplayPolygonCleanup.#PARAMETRIC_COINCIDENCE_TOLERANCE * ReplayPolygonCleanup.#PARAMETRIC_COINCIDENCE_TOLERANCE

    /** @type {import('./types.mjs').ReplayMesh} */
    #mesh
    /** @type {number[]} */
    #vertices
    /** @type {number[][]} */
    #positions
    /** @type {Set<number>} */
    #vertexSet
    /** @type {import('./types.mjs').ReplayLink[]} */
    #polygonLinks
    /** @type {Set<number>} */
    #survivors
    /** @type {import('./integer-data-map.mjs').IntegerDataMap} */
    #loopEdges

    /**
     * Captures one replacement polygon and the mesh views reused throughout the walk.
     * @param {import('./types.mjs').ReplayMesh} mesh Mutable replay mesh after the boundary-side deletions.
     * @param {number[]} vertices Vertex indices in polygon traversal order.
     * @param {number[][]} positions Indexed coordinates in the meshing UV plane.
     * @param {Set<number>} boundaryLinks Link IDs that form the replacement polygon and must survive.
     * @param {import('./integer-data-map.mjs').IntegerDataMap} loopEdges Link orientations accumulated as incident triangles are removed.
     */
    constructor(mesh, vertices, positions, boundaryLinks, loopEdges) {
        this.#mesh = mesh
        this.#vertices = vertices
        this.#positions = positions
        this.#survivors = new Set(boundaryLinks)
        this.#vertexSet = new Set(vertices)
        this.#polygonLinks = [...boundaryLinks].map((id) => mesh.links.get(id)).filter(Boolean)
        this.#loopEdges = loopEdges
    }

    /**
     * Ports the interior walk of polygon cleanup.
     * The caller has already removed the boundary-side triangles. Frontier links survive
     * unless they cross a non-frontier polygon edge.
     *
     * @param {import('./types.mjs').ReplayMesh} mesh Replay mesh whose link and triangle incidence is updated in place.
     * @param {number[]} vertices Vertex indices in polygon traversal order.
     * @param {number[][]} positions Indexed coordinates in the meshing UV plane.
     * @param {Set<number>} boundaryLinks Polygon links that must survive.
     * @param {import('./integer-data-map.mjs').IntegerDataMap} loopEdges Link orientations accumulated during triangle deletion.
     * @returns {number} Number of additional live triangles removed by the interior walk.
     */
    static run(mesh, vertices, positions, boundaryLinks, loopEdges) {
        ReplayNodeLinkIteration.beginLinkIteration(mesh.nodeLinks)
        try {
            const before = mesh.triangles.size
            const cleanup = new ReplayPolygonCleanup(mesh, vertices, positions, boundaryLinks, loopEdges)
            cleanup.#walk()
            return before - mesh.triangles.size
        } finally {
            ReplayNodeLinkIteration.endLinkIteration(mesh.nodeLinks)
        }
    }

    /**
     * Walks each replacement vertex and its discovered interior neighbors depth first.
     * @returns {void}
     */
    #walk() {
        for (const firstVictim of this.#vertices) {
            const frames = []
            let victim = firstVictim
            // Each frame holds the remaining children of one recursive visit.
            while (victim !== undefined) {
                const victims = this.#walkVertex(victim)
                if (victims.length > 0) {
                    frames.push({ values: victims, next: 0 })
                }
                const frame = frames.at(-1)
                victim = frame?.values[frame.next++]
                if (frame && frame.next === frame.values.length) {
                    frames.pop()
                }
            }
        }
    }

    /**
     * Walks one vertex's live adjacency in append order.
     * @param {number} vertex Index of the node whose links are visited.
     * @returns {number[]} Neighbor indices inside the polygon that need a subsequent visit.
     */
    #walkVertex(vertex) {
        const mesh = this.#mesh
        const survivors = this.#survivors
        const victims = []
        for (const id of ReplayNodeLinkIteration.iterateLinks(mesh.nodeLinks, vertex)) {
            if (survivors.has(id)) {
                continue
            }
            const link = mesh.links.get(id)
            // Indexed link lookup can still encounter a removed slot through the next pointer of a removed node.
            if (!link) {
                continue
            }
            if (link.frontier && !link.fixed) {
                if (!this.#intersectsBoundary(link, true)) {
                    survivors.add(id)
                    continue
                }
            } else {
                const other = link.firstNode === vertex ? link.lastNode : link.firstNode
                if (!this.#vertexSet.has(other)) {
                    if (this.#isInside(this.#positions[other])) {
                        victims.push(other)
                    } else {
                        this.#removeCrossingChain(id, other)
                        continue
                    }
                }
            }
            survivors.add(id)
            this.#removeIncidentTriangles(id)
        }
        return victims
    }

    /**
     * Visits a chain of intersecting links in depth-first order using an explicit stack.
     * @param {number} firstId ID of the first link tested for a crossing.
     * @param {number} firstEnd Index of its endpoint away from the original vertex.
     * @returns {void} Removes triangles on eligible crossing links in traversal order.
     */
    #removeCrossingChain(firstId, firstEnd) {
        const mesh = this.#mesh
        const survivors = this.#survivors
        const frames = [{ iterator: [firstId][Symbol.iterator](), vertex: null, end: firstEnd }]
        while (frames.length > 0) {
            const frame = frames.at(-1)
            const step = frame.iterator.next()
            if (step.done) {
                frames.pop()
                continue
            }
            const id = step.value
            if (survivors.has(id)) {
                continue
            }
            const link = mesh.links.get(id)
            if (!link) {
                continue
            }
            survivors.add(id)
            if (!this.#intersectsBoundary(link, false)) {
                continue
            }
            this.#removeIncidentTriangles(id)
            const end = frame.vertex === null ? frame.end : link.firstNode === frame.vertex ? link.lastNode : link.firstNode
            frames.push({ iterator: ReplayNodeLinkIteration.iterateLinks(mesh.nodeLinks, end), vertex: end })
        }
    }

    /**
     * Deletes the incident triangles on a link in index pair order.
     * @param {number} id ID of the link whose triangle slots are visited.
     * @returns {void} Updates the mesh and boundary loop edges in place.
     */
    #removeIncidentTriangles(id) {
        const link = this.#mesh.links.get(id)
        // Deleting the first triangle updates the live incidence list. Snapshot
        // the slots so the second triangle is still visited in traversal order.
        for (const triangleId of link?.triangleIds.slice() ?? []) {
            ReplayLinks.deleteTriangle(this.#mesh, triangleId, this.#loopEdges)
        }
    }

    /**
     * Applies the frontier exclusion and bounding-box test before segment intersection.
     * @param {import('./types.mjs').ReplayLink} link Candidate segment in the meshing UV plane.
     * @param {boolean} considerPointOnEdge Whether contact in a segment interior counts as an intersection.
     * @returns {boolean} Whether the candidate intersects an eligible polygon edge.
     */
    #intersectsBoundary(link, considerPointOnEdge) {
        const positions = this.#positions
        const first = positions[link.firstNode]
        const last = positions[link.lastNode]
        for (const polygonLink of this.#polygonLinks) {
            if (link.frontier && !link.fixed && polygonLink.frontier && !polygonLink.fixed) {
                continue
            }
            const a = positions[polygonLink.firstNode]
            const b = positions[polygonLink.lastNode]
            if (ReplayPolygonCleanup.#boxesDisjoint(first, last, a, b)) {
                continue
            }
            if (ReplayPolygonPredicates.segmentsIntersect(first, last, a, b, false, considerPointOnEdge)) {
                return true
            }
        }
        return false
    }

    /**
     * Applies the parametric-coincidenceTolerance enlargement from bounding box update.
     * @param {number[]} a First UV endpoint of the candidate link.
     * @param {number[]} b Last UV endpoint of the candidate link.
     * @param {number[]} c First UV endpoint of the polygon link.
     * @param {number[]} d Last UV endpoint of the polygon link.
     * @returns {boolean} Whether the two enlarged segment boxes are disjoint.
     */
    static #boxesDisjoint(a, b, c, d) {
        const tolerance = ReplayPolygonCleanup.#PARAMETRIC_COINCIDENCE_TOLERANCE
        for (let axis = 0; axis < 2; axis += 1) {
            if (
                Math.max(a[axis], b[axis]) + tolerance < Math.min(c[axis], d[axis]) - tolerance ||
                Math.max(c[axis], d[axis]) + tolerance < Math.min(a[axis], b[axis]) - tolerance
            ) {
                return true
            }
        }
        return false
    }

    /**
     * Tests polygon membership with the signed angle sum from isVertexInsidePolygon.
     * @param {number[]} point UV point to classify.
     * @returns {boolean} Whether the winding is a full turn or the point coincides with a polygon vertex.
     */
    #isInside(point) {
        const vertices = this.#vertices
        const positions = this.#positions
        const squaredTolerance = ReplayPolygonCleanup.#SQUARED_COINCIDENCE_TOLERANCE
        let previous = [positions[vertices[0]][0] - point[0], positions[vertices[0]][1] - point[1]]
        if (previous[0] * previous[0] + previous[1] * previous[1] < squaredTolerance) {
            return true
        }
        let angle = 0
        for (let index = 1; index <= vertices.length; index += 1) {
            const position = positions[vertices[index % vertices.length]]
            const current = [position[0] - point[0], position[1] - point[1]]
            if (current[0] * current[0] + current[1] * current[1] < squaredTolerance) {
                return true
            }
            angle += ReplayPolygonPredicates.signedAngle(current, previous)
            previous = current
        }
        return Math.abs(Math.abs(angle) - 2 * Math.PI) <= 1e-12
    }
}
