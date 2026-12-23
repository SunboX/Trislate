import { InverseTrigonometry } from '../../../../brep/surfaces/analytic/numeric/elementary-functions.mjs'
import { ReplayNodeLinkIteration } from './node-incidence.mjs'
import { ReplayLinks } from './link-replay.mjs'
import { PcurveCache } from '../projected-pcurves/cache/pcurve.mjs'

/** Classifies intersections and vertex positions during polygon replay. */
export class ReplayPolygonPredicates {
    /**
     * Reports whether one candidate decomposition link intersects the polygon boundary away from shared endpoints.
     *
     * @param {number[][]} boundaryUvs Boundary UV coordinates.
     * @param {number[]} polygon Ordered polygon link infos.
     * @param {{min: number[], max: number[]}[]} polygonBoxes Bounding boxes for each polygon edge.
     * @param {Map<string, {id: number, firstNode: number, lastNode: number}>} computedLinks Polygon link table.
     * @param {number} firstVertexIndex Candidate link start.
     * @param {number} secondVertexIndex Candidate link end.
     * @param {number} skippedEdgeIndex Edge index whose start vertex defines the candidate pivot.
     * @returns {boolean} `true` when the candidate link crosses a non-adjacent polygon edge.
     * @internal
     */
    static linkIntersectsBoundary(
        boundaryUvs,
        polygon,
        polygonBoxes,
        computedLinks,
        firstVertexIndex,
        secondVertexIndex,
        skippedEdgeIndex
    ) {
        const first = boundaryUvs[firstVertexIndex]
        const second = boundaryUvs[secondVertexIndex]
        const candidateBox = ReplayPolygonPredicates.buildBox(first, second)

        for (let polygonIndex = 1; polygonIndex < polygon.length; polygonIndex += 1) {
            if (polygonIndex === skippedEdgeIndex) {
                continue
            }

            if (ReplayPolygonPredicates.boxesDisjoint(candidateBox, polygonBoxes[polygonIndex])) {
                continue
            }

            // Segment intersection receives the stored mesh edge, not its polygon occurrence.
            const [edgeStartIndex, edgeEndIndex] = ReplayPolygonPredicates.orientedNodes(computedLinks, Math.abs(polygon[polygonIndex]))
            if (ReplayPolygonPredicates.#unorderedEdgeEquals([firstVertexIndex, secondVertexIndex], [edgeStartIndex, edgeEndIndex])) {
                continue
            }

            if (ReplayPolygonPredicates.segmentsIntersect(first, second, boundaryUvs[edgeStartIndex], boundaryUvs[edgeEndIndex])) {
                return true
            }
        }

        return false
    }

    /**
     * Returns the unordered storage key for one polygon link.
     *
     * @param {number} firstNode First link node.
     * @param {number} secondNode Second link node.
     * @returns {string} Unordered link key.
     * @internal
     */
    static linkKey(firstNode, secondNode) {
        return firstNode < secondNode ? `${firstNode}:${secondNode}` : `${secondNode}:${firstNode}`
    }

    /**
     * Resolves the oriented node pair for one polygon link info.
     *
     * @param {Map<string, {id: number, firstNode: number, lastNode: number}>} computedLinks Polygon link table.
     * @param {number} linkInfo Oriented link info.
     * @returns {number[]} Oriented `[firstNode, lastNode]` pair.
     * @internal
     */
    static orientedNodes(computedLinks, linkInfo) {
        const linkId = Math.abs(linkInfo)
        const indexedLink = computedLinks.get(linkId)
        if (indexedLink?.id === linkId) {
            return linkInfo > 0 ? [indexedLink.firstNode, indexedLink.lastNode] : [indexedLink.lastNode, indexedLink.firstNode]
        }
        for (const link of computedLinks.values()) {
            if (link.id === linkId) {
                return linkInfo > 0 ? [link.firstNode, link.lastNode] : [link.lastNode, link.firstNode]
            }
        }

        throw new Error('Missing polygon link during oriented-node lookup')
    }

    /**
     * Enlarges a polygon edge box by the coincidence tolerance.
     *
     * @param {number[]} first First UV point.
     * @param {number[]} second Second UV point.
     * @returns {{min: number[], max: number[]}} Enlarged UV box.
     * @internal
     */
    static buildBox(first, second) {
        const precision = 1e-9
        return {
            min: [Math.min(first[0], second[0]) - precision, Math.min(first[1], second[1]) - precision],
            max: [Math.max(first[0], second[0]) + precision, Math.max(first[1], second[1]) + precision]
        }
    }

    /**
     * Reports whether two polygon edge boxes are disjoint.
     *
     * @param {{min: number[], max: number[]}} first First box.
     * @param {{min: number[], max: number[]}} second Second box.
     * @returns {boolean} `true` when the boxes do not overlap.
     * @internal
     */
    static boxesDisjoint(first, second) {
        return first.max[0] < second.min[0] || second.max[0] < first.min[0] || first.max[1] < second.min[1] || second.max[1] < first.min[1]
    }

    /**
     * Tests two segments for an intersection that blocks polygon decomposition.
     *
     * The simple-polygon splitter ignores plain endpoint touches and single point-on-segment
     * cases while still rejecting glued overlaps and proper crossings. The earlier JS helper treated
     * all collinear touches as intersections, which rejected valid local pivots and produced the long
     * toroidal fan that the geometry kernel never emits.
     *
     * @param {number[]} startA First segment start.
     * @param {number[]} endA First segment end.
     * @param {number[]} startB Second segment start.
     * @param {number[]} endB Second segment end.
     * @param {boolean} [considerEndPointTouch=false] Include shared endpoint intersections.
     * @param {boolean} [considerPointOnSegment=false] Include a single endpoint lying on the other segment.
     * @returns {boolean} True if the intersection disqualifies this candidate link.
     * @internal
     */
    static segmentsIntersect(
        startA,
        endA,
        startB,
        endB,
        considerEndPointTouch = false,
        considerPointOnSegment = false
    ) {
        const pointHash = [
            ReplayPolygonPredicates.classifyPoint(startA, endA, startB),
            ReplayPolygonPredicates.classifyPoint(startA, endA, endB),
            ReplayPolygonPredicates.classifyPoint(startB, endB, startA),
            ReplayPolygonPredicates.classifyPoint(startB, endB, endA)
        ]
        const positionHash = pointHash[0] + pointHash[1] + pointHash[2] + pointHash[3]

        if (pointHash[0] < 0 || pointHash[1] < 0) {
            return positionHash === -1 || considerEndPointTouch
        }

        if (positionHash === 1) {
            return considerPointOnSegment
        }

        if (positionHash === 2) {
            return true
        }

        const firstDirection = [endA[0] - startA[0], endA[1] - startA[1]]
        const secondDirection = [endB[0] - startB[0], endB[1] - startB[1]]
        const offsetDirection = [startB[0] - startA[0], startB[1] - startA[1]]

        const crossFirstSecond = firstDirection[0] * secondDirection[1] - firstDirection[1] * secondDirection[0]
        const crossFirstOffset = offsetDirection[0] * secondDirection[1] - offsetDirection[1] * secondDirection[0]
        if (Math.abs(crossFirstSecond) < 2 ** -1022) {
            if (Math.abs(crossFirstOffset) < 2 ** -1022) {
                return positionHash < -2 || positionHash === -1
            }

            return false
        }

        const firstParameter = crossFirstOffset / crossFirstSecond
        const crossSecondOffset = offsetDirection[0] * firstDirection[1] - offsetDirection[1] * firstDirection[0]
        const secondParameter = crossSecondOffset / crossFirstSecond
        const precision = 1e-9
        const endPrecision = 1 - precision

        return firstParameter >= precision && firstParameter <= endPrecision && secondParameter >= precision && secondParameter <= endPrecision
    }

    /**
     * Classifies one point against the segment-touch rules used by segment intersection.
     *
     * The return values intentionally mirror point classification:
     * `0` for out of range, `1` for point-on-segment, and `-1` for endpoint coincidence.
     *
     * @param {number[]} segmentStart Segment start point.
     * @param {number[]} segmentEnd Segment end point.
     * @param {number[]} point Query point.
     * @returns {number} Ordered point classification.
     * @internal
     */
    static classifyPoint(segmentStart, segmentEnd, point) {
        const precision = 1e-9
        const squarePrecision = precision * precision
        const firstDirection = [segmentEnd[0] - segmentStart[0], segmentEnd[1] - segmentStart[1]]
        const secondDirection = [point[0] - segmentStart[0], point[1] - segmentStart[1]]

        let distance = Math.abs(firstDirection[0] * secondDirection[1] - firstDirection[1] * secondDirection[0])
        const firstSquaredModulus = firstDirection[0] * firstDirection[0] + firstDirection[1] * firstDirection[1]
        if (distance > precision) {
            if (firstSquaredModulus <= 1e-30) {
                return 0
            }

            distance = (distance * distance) / firstSquaredModulus
            if (distance > squarePrecision) {
                return 0
            }
        }

        const multiplied = [firstDirection[0] * secondDirection[0], firstDirection[1] * secondDirection[1]]
        if (multiplied[0] < 0 || multiplied[1] < 0) {
            return 0
        }

        const secondSquaredModulus = secondDirection[0] * secondDirection[0] + secondDirection[1] * secondDirection[1]
        if (firstSquaredModulus < secondSquaredModulus) {
            return 0
        }

        if (ReplayPolygonPredicates.#pointsEqual(point, segmentStart, precision) || ReplayPolygonPredicates.#pointsEqual(point, segmentEnd, precision)) {
            return -1
        }

        return 1
    }

    /**
     * Compares two UV points using the polygon-decomposition tolerance.
     *
     * @param {number[]} first First UV point.
     * @param {number[]} second Second UV point.
     * @param {number} tolerance Comparison tolerance.
     * @returns {boolean} `true` when both coordinates match within tolerance.
     * @private
     */
    static #pointsEqual(first, second, tolerance) {
        return Math.abs(first[0] - second[0]) <= tolerance && Math.abs(first[1] - second[1]) <= tolerance
    }

    /**
     * Reports whether two edges connect the same unordered vertex pair.
     *
     * @param {number[]} firstEdge First edge vertex pair.
     * @param {number[]} secondEdge Second edge vertex pair.
     * @returns {boolean} `true` when both edges connect the same two vertices.
     * @private
     */
    static #unorderedEdgeEquals(firstEdge, secondEdge) {
        return (
            (firstEdge[0] === secondEdge[0] && firstEdge[1] === secondEdge[1]) ||
            (firstEdge[0] === secondEdge[1] && firstEdge[1] === secondEdge[0])
        )
    }

    /**
     * Evaluates signed angle between 2D vectors with its square-root norms and asin/acos branches.
     * Polygon decomposition compares these angles exactly when pivot distances tie.
     * @param {number[]} first First nonzero planar vector.
     * @param {number[]} second Second nonzero planar vector.
     * @returns {number} Signed angle in radians.
     */
    static vectorAngle(first, second) {
        const denominator = Math.sqrt(first[0] * first[0] + first[1] * first[1]) * Math.sqrt(second[0] * second[0] + second[1] * second[1])
        const cosine = (first[0] * second[0] + first[1] * second[1]) / denominator
        const sine = (first[0] * second[1] - first[1] * second[0]) / denominator
        if (cosine > -Math.SQRT1_2 && cosine < Math.SQRT1_2) {
            return sine > 0 ? InverseTrigonometry.acos(cosine) : -InverseTrigonometry.acos(cosine)
        }
        return cosine > 0
            ? InverseTrigonometry.asin(sine)
            : sine > 0
              ? Math.PI - InverseTrigonometry.asin(sine)
              : -Math.PI - InverseTrigonometry.asin(sine)
    }

    /**
     * Computes a signed angle using the same operation order and JavaScript inverse trigonometry.
     * Used by replay cleanup, the left-turn walk, and face intersection checking.
     * @param {number[]} first First nonzero vector in the meshing UV plane.
     * @param {number[]} second Second nonzero vector in the meshing UV plane.
     * @returns {number} Signed angle from the first vector to the second in radians.
     */
    static signedAngle(first, second) {
        const denominator = Math.sqrt(first[0] * first[0] + first[1] * first[1]) * Math.sqrt(second[0] * second[0] + second[1] * second[1])
        const cosine = (first[0] * second[0] + first[1] * second[1]) / denominator
        const sine = (first[0] * second[1] - first[1] * second[0]) / denominator
        if (cosine > -Math.SQRT1_2 && cosine < Math.SQRT1_2) {
            return sine > 0 ? Math.acos(cosine) : -Math.acos(cosine)
        }
        if (cosine > 0) {
            return Math.asin(sine)
        }
        return sine > 0 ? Math.PI - Math.asin(sine) : -Math.PI - Math.asin(sine)
    }
}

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
    /** @type {import('./cavity-edge-workspace.mjs').IntegerDataMap} */
    #loopEdges

    /**
     * Captures one replacement polygon and the mesh views reused throughout the walk.
     * @param {import('./types.mjs').ReplayMesh} mesh Mutable replay mesh after the boundary-side deletions.
     * @param {number[]} vertices Vertex indices in polygon traversal order.
     * @param {number[][]} positions Indexed coordinates in the meshing UV plane.
     * @param {Set<number>} boundaryLinks Link IDs that form the replacement polygon and must survive.
     * @param {import('./cavity-edge-workspace.mjs').IntegerDataMap} loopEdges Link orientations accumulated as incident triangles are removed.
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
     * @param {import('./cavity-edge-workspace.mjs').IntegerDataMap} loopEdges Link orientations accumulated during triangle deletion.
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

/**
 * Shares the connectivity of equal constrained polygons within one private import.
 *
 * Constrained Delaunay triangulation is a pure function of the registered nodes, their order, the links between them, the
 * tolerance and the circumcircle index cells. Congruent faces of one model register exactly the same values, because
 * their parameter space does not contain the face location. One record holds all of these inputs as binary64
 * values and is accepted only when every bit is equal, including the sign of zero. Faces that differ by one
 * rounding step are triangulated separately. Records live in the bounded storage of the mesh operation.
 */
export class RepeatedPolygon {
    // Encoding buffer of the polygon being looked up. It only grows and is read before the next lookup starts.
    static #values = new Float64Array(1024)
    static #words = new Int32Array(RepeatedPolygon.#values.buffer)

    #key
    #input
    #indices = null
    #triangleOrders = null

    /**
     * Creates a record that waits for the result of its polygon.
     * @param {string} key Storage key derived from all input bits.
     * @param {Int32Array} input Owned copy of the encoded input.
     */
    constructor(key, input) {
        this.#key = key
        this.#input = input
    }

    /**
     * Finds the record of an equal polygon, or starts one for a polygon that has not been triangulated yet.
     *
     * The raw nodes decide duplicates and the frontier cleanup, the metric nodes decide the Delaunay predicates.
     * The face range itself enters the triangulation only through the metric nodes and the tolerance.
     * @param {number} boundaryCount Number of leading frontier nodes.
     * @param {number[][]} positions Frontier and interior nodes in face parameters.
     * @param {number[][]} geometryPositions The same nodes in the metric of the mesher.
     * @param {import('./types.mjs').ReplayPolygonOptions} options Options of a triangulation that discards its graph and records no diagnostics.
     * @returns {RepeatedPolygon|null} Record to read or to complete, or null when the polygon cannot be shared.
     */
    static resolve(boundaryCount, positions, geometryPositions, options) {
        const storage = PcurveCache.getPreparedTransferStorage()
        if (!storage || boundaryCount < 3) {
            return null
        }
        const length = RepeatedPolygon.#encode(boundaryCount, positions, geometryPositions, options)
        if (length === 0) {
            return null
        }
        const words = RepeatedPolygon.#words
        let hash = length
        for (let index = 0; index < length; index++) {
            hash = Math.imul(hash ^ words[index], 16777619)
            hash ^= hash >>> 15
        }
        const key = `polygon:${hash}`
        const record = storage.get(key)
        if (record && record.#hasInput(length)) {
            return record
        }
        return new RepeatedPolygon(key, words.slice(0, length))
    }

    /**
     * Writes every input of the triangulation into the shared buffer.
     * @param {number} boundaryCount Number of leading frontier nodes.
     * @param {number[][]} positions Frontier and interior nodes in face parameters.
     * @param {number[][]} geometryPositions The same nodes in the metric of the mesher.
     * @param {import('./types.mjs').ReplayPolygonOptions} options Triangulation options.
     * @returns {number} Number of 32-bit words written, or 0 when an option selects a path that is not shared.
     */
    static #encode(boundaryCount, positions, geometryPositions, options) {
        const { boundaryInsertionOrder, interiorInsertionOrder, constraintEdges, constraintBoundaryEdges, circleCellCounts } = options
        if (Array.isArray(boundaryInsertionOrder) || Array.isArray(interiorInsertionOrder) || RepeatedPolygon.#hasSeparateBase(options)) {
            return 0
        }
        const linkCount = Array.isArray(constraintEdges) ? constraintEdges.length : -1
        const boundaryLinkCount = Array.isArray(constraintBoundaryEdges) ? constraintBoundaryEdges.length : -1
        RepeatedPolygon.#reserve(8 + 4 * positions.length + 2 * (Math.max(linkCount, 0) + Math.max(boundaryLinkCount, 0)))
        const values = RepeatedPolygon.#values
        values[0] = boundaryCount
        values[1] = positions.length
        // An absent link list selects the closed loop and its own seed order, an empty one only the closed loop.
        values[2] = linkCount
        values[3] = boundaryLinkCount
        values[4] =
            (boundaryInsertionOrder === 'sum' ? 1 : 0) +
            (interiorInsertionOrder === 'sum' ? 2 : 0) +
            (options.applyReplayFrontierAdjust !== false ? 4 : 0) +
            (options.constraintEdgeOrderMode === 'boundary' ? 8 : 0)
        // LinkReplay gives every absent or nonfinite tolerance the same default.
        const tolerance = options.replaySquaredTolerance ?? options.geometryScale?.replaySquaredTolerance
        values[5] = Number.isFinite(tolerance) ? tolerance : -1
        // ReplayCircumcircleSelection reads a missing or invalid count as zero.
        values[6] = Number(circleCellCounts?.[0]) || 0
        values[7] = Number(circleCellCounts?.[1]) || 0
        let offset = 8
        for (let index = 0; index < positions.length; index++) {
            const uv = positions[index]
            const metric = geometryPositions[index]
            values[offset] = uv[0]
            values[offset + 1] = uv[1]
            values[offset + 2] = metric[0]
            values[offset + 3] = metric[1]
            offset += 4
        }
        offset = RepeatedPolygon.#encodeLinks(constraintEdges, linkCount, offset)
        offset = RepeatedPolygon.#encodeLinks(constraintBoundaryEdges, boundaryLinkCount, offset)
        return offset * 2
    }

    /**
     * Reports whether the frontier is triangulated by a caller-selected base instead of the node insertion.
     * @param {import('./types.mjs').ReplayPolygonOptions} options Triangulation options.
     * @returns {boolean} Whether other coordinates than the encoded ones enter the result.
     */
    static #hasSeparateBase(options) {
        return options.boundaryBaseMode === 'classifier_replay' || options.boundaryBaseMode === 'ordered_polygon'
    }

    /**
     * Appends the directed node pairs of one link list.
     * @param {number[][]|null|undefined} links Link list; an undefined entry is stored like an invalid pair, which the mesher skips.
     * @param {number} count Number of entries, or -1 without a list.
     * @param {number} offset First free value.
     * @returns {number} Next free value.
     */
    static #encodeLinks(links, count, offset) {
        const values = RepeatedPolygon.#values
        for (let index = 0; index < count; index++) {
            const link = links[index]
            values[offset] = Number(link?.[0])
            values[offset + 1] = Number(link?.[1])
            offset += 2
        }
        return offset
    }

    /**
     * Enlarges the encoding buffer when a polygon needs more room. Its previous content is not kept.
     * @param {number} count Required number of binary64 values.
     * @returns {void}
     */
    static #reserve(count) {
        if (RepeatedPolygon.#values.length < count) {
            RepeatedPolygon.#values = new Float64Array(2 * count)
            RepeatedPolygon.#words = new Int32Array(RepeatedPolygon.#values.buffer)
        }
    }

    /**
     * Compares the encoded polygon with this record bit by bit.
     * @param {number} length Number of words of the encoded polygon.
     * @returns {boolean} Whether both polygons have exactly the same input.
     */
    #hasInput(length) {
        const input = this.#input
        if (input.length !== length) {
            return false
        }
        const words = RepeatedPolygon.#words
        for (let index = 0; index < length; index++) {
            if (input[index] !== words[index]) {
                return false
            }
        }
        return true
    }

    /**
     * Returns the retained connectivity for another face.
     * @returns {{indices: number[], triangleOrders: number[]}|null} Independent copies, or null before the first triangulation.
     */
    read() {
        return this.#indices ? { indices: this.#indices.slice(), triangleOrders: this.#triangleOrders.slice() } : null
    }

    /**
     * Completes the record with the result of its polygon and puts it into the storage of the mesh operation.
     * @param {number[]} indices Flat node indices; copied because the face that receives them may edit them.
     * @param {number[]} triangleOrders Element IDs; copied for the same reason.
     * @returns {void}
     */
    retain(indices, triangleOrders) {
        const storage = PcurveCache.getPreparedTransferStorage()
        this.#indices = indices.slice()
        this.#triangleOrders = triangleOrders.slice()
        storage?.set(this.#key, this, this.#input.byteLength + 8 * (indices.length + triangleOrders.length) + 256)
    }
}
