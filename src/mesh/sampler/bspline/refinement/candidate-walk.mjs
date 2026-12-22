import { PackedMap } from '../polygons/packed-map.mjs'
import { ElementDomain } from '../polygons/element-domain.mjs'

/**
 * Orders the deflection-control candidate walk: which stored triangle comes next, which node of a
 * triangle starts its link walk, and the constrained-link keys both decisions test.
 *
 * Mesh refinement visits the active triangles and reads each element's
 * nodes and links in their stored order. These helpers reproduce that order for flat triangle views.
 */
export class CandidateTriangleWalk {
    /**
     * Resolves an explicitly requested triangle traversal for a control or diagnostic mesh.
     * Refinement visits the active triangles in packed-map order. The normal face
     * path already exports triangles in this order. A separate flat view can use its stored
     * element IDs to recover the order of the same live graph without altering either input.
     * @param {object} triangulation Stored indices and optional live replay graph.
     * @param {number} boundaryCount Number of boundary vertices.
     * @param {'boundary_first'|'ordered_replay'|null} mode Explicit traversal mode.
     * @returns {number[]} Offsets into the supplied triangle array.
     * @internal
     */
    static offsets(triangulation, boundaryCount, mode) {
        const indices = triangulation?.indices ?? []
        const offsets = CandidateTriangleWalk.#sequentialOffsets(indices.length)
        if (offsets.length < 2) {
            return offsets
        }

        const orders = triangulation?.triangleOrders
        if (mode === 'ordered_replay') {
            const domain = triangulation?.replayState?.triangles
            if (
                !(domain instanceof PackedMap || domain instanceof ElementDomain) ||
                !Array.isArray(orders) ||
                orders.length !== offsets.length
            ) {
                return offsets
            }
            const offsetsById = new Map()
            for (const offset of offsets) {
                const id = orders[offset / 3]
                if (!domain.has(id) || offsetsById.has(id)) {
                    return offsets
                }
                offsetsById.set(id, offset)
            }
            const ordered = []
            /**
             * Appends the stored offset of one element visited in traversal order.
             * @param {number} id Live element ID.
             * @returns {void}
             */
            const appendOffset = (id) => {
                const offset = offsetsById.get(id)
                if (offset !== undefined) {
                    ordered.push(offset)
                }
            }
            if (domain instanceof ElementDomain) {
                // The same traversal order, without handing out element records.
                domain.forEachId(appendOffset)
            } else {
                domain.forEachInBucketOrder((triangle, id) => appendOffset(id))
            }
            return ordered
        }

        if (mode !== 'boundary_first' || boundaryCount <= 0) {
            return offsets
        }
        const triangleKeys = offsets.map((offset) => {
            const inserted = indices.slice(offset, offset + 3).filter((node) => node >= boundaryCount)
            return { count: inserted.length, newest: inserted.length ? Math.max(...inserted) : -1 }
        })
        const storedOrders = Array.isArray(orders) && orders.length === offsets.length ? orders : null
        return offsets.sort((left, right) => {
            const a = left / 3
            const b = right / 3
            return (
                triangleKeys[a].count - triangleKeys[b].count ||
                triangleKeys[a].newest - triangleKeys[b].newest ||
                (storedOrders?.[a] ?? Number.POSITIVE_INFINITY) - (storedOrders?.[b] ?? Number.POSITIVE_INFINITY) ||
                left - right
            )
        })
    }

    /**
     * Builds one sequential triangle-offset list for a flat triangle index buffer.
     *
     * @param {number} indexCount Flat triangle index count.
     * @returns {number[]} Sequential triangle offsets.
     * @private
     */
    static #sequentialOffsets(indexCount) {
        const triangleOffsets = []
        for (let index = 0; index < indexCount; index += 3) {
            triangleOffsets.push(index)
        }
        return triangleOffsets
    }

    /**
     * Builds the set of boundary edge keys for one polygon with stable boundary-first indexing.
     *
     * @param {number} boundaryVertexCount Number of boundary vertices.
     * @param {number[][]|null} [constraintEdges=null] Explicit boundary links.
     * @returns {Set<string>} Boundary edge keys.
     * @internal
     */
    static boundaryEdgeKeys(boundaryVertexCount, constraintEdges = null) {
        const edgeKeys = new Set()
        if (Array.isArray(constraintEdges) && constraintEdges.length > 0) {
            for (const edge of constraintEdges) {
                if (!Array.isArray(edge) || edge.length < 2) {
                    continue
                }
                const firstIndex = Number(edge[0])
                const secondIndex = Number(edge[1])
                if (
                    !Number.isInteger(firstIndex) ||
                    !Number.isInteger(secondIndex) ||
                    firstIndex < 0 ||
                    secondIndex < 0 ||
                    firstIndex >= boundaryVertexCount ||
                    secondIndex >= boundaryVertexCount ||
                    firstIndex === secondIndex
                ) {
                    continue
                }

                edgeKeys.add(CandidateTriangleWalk.edgeKey(firstIndex, secondIndex))
            }
            if (edgeKeys.size > 0) {
                return edgeKeys
            }
        }

        for (let index = 0; index < boundaryVertexCount; index += 1) {
            edgeKeys.add(CandidateTriangleWalk.edgeKey(index, (index + 1) % boundaryVertexCount))
        }
        return edgeKeys
    }

    /**
     * Builds one stable undirected edge key.
     *
     * @param {number} firstIndex First vertex index.
     * @param {number} secondIndex Second vertex index.
     * @returns {string} Stable edge key.
     * @internal
     */
    static edgeKey(firstIndex, secondIndex) {
        return firstIndex < secondIndex ? `${firstIndex}:${secondIndex}` : `${secondIndex}:${firstIndex}`
    }

    /**
     * Rotates one triangle into the live-element node walk used for control candidates.
     *
     * The solver creates new Delaunay elements around the free vertex that triggered the split, so the
     * deflection-control pass sees that inserted node before the two existing edge nodes. Replaying
     * that cyclic order keeps link-midpoint candidates aligned without changing the triangle geometry.
     *
     * @param {number[]} triangle Triangle vertex indices.
     * @param {number} boundaryVertexCount Number of non-free frontier vertices at the start of the pool.
     * @param {'inserted_first'|undefined} mode Candidate triangle vertex ordering mode.
     * @param {Set<string>} boundaryEdgeKeys Constrained boundary-link keys.
     * @param {number[][]} positions Triangulation UV positions.
     * @returns {number[]} Triangle indices in control-candidate visit order.
     * @internal
     */
    static rotate(triangle, boundaryVertexCount, mode, boundaryEdgeKeys = new Set(), positions = []) {
        if (mode !== 'inserted_first') {
            return triangle
        }

        let insertedOffset = -1
        for (let offset = 0; offset < triangle.length; offset += 1) {
            if (triangle[offset] < boundaryVertexCount) {
                continue
            }
            if (insertedOffset === -1 || triangle[offset] > triangle[insertedOffset]) {
                insertedOffset = offset
            }
        }
        if (insertedOffset <= 0) {
            return CandidateTriangleWalk.#rotateSingleBoundaryLink(triangle, boundaryEdgeKeys, positions)
        }

        const insertedFirstTriangle = [...triangle.slice(insertedOffset), ...triangle.slice(0, insertedOffset)]
        return (
            CandidateTriangleWalk.#rotateRectangularSingleBoundaryLink(insertedFirstTriangle, boundaryEdgeKeys, positions) ??
            insertedFirstTriangle
        )
    }

    /**
     * Rotates rectangular boundary fan triangles without applying the distance fallback.
     *
     * Triangles that already arrive with their newest free vertex first still need the side-local
     * boundary orientation for the two constrained-side vertices. The generic distance fallback is only
     * used when the raw live-mesh order did not already expose the inserted vertex first.
     *
     * @param {number[]} triangle Triangle vertex indices.
     * @param {Set<string>} boundaryEdgeKeys Constrained boundary-link keys.
     * @param {number[][]} positions Triangulation UV positions.
     * @returns {number[]|null} Rotated triangle indices, or `null` when no rectangular side rule applies.
     * @private
     */
    static #rotateRectangularSingleBoundaryLink(triangle, boundaryEdgeKeys, positions) {
        const constrainedEdgeOffsets = []
        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            if (boundaryEdgeKeys.has(CandidateTriangleWalk.edgeKey(triangle[edgeIndex], triangle[(edgeIndex + 1) % 3]))) {
                constrainedEdgeOffsets.push(edgeIndex)
            }
        }

        if (constrainedEdgeOffsets.length !== 1) {
            return null
        }

        const constrainedOffset = constrainedEdgeOffsets[0]
        return CandidateTriangleWalk.#rotateRectangularBoundarySide(
            triangle[(constrainedOffset + 2) % 3],
            triangle[constrainedOffset],
            triangle[(constrainedOffset + 1) % 3],
            positions
        )
    }

    /**
     * Rotates frontier triangles so the solver visits the lone constrained link as the middle edge.
     *
     * The deflection-control walk uses the triangle edge order retained by the live mesh. For
     * one-frontier-link triangles, that order reaches the two free links before and after the frontier
     * link, which affects the ordered candidate budget when both free links are valid candidates.
     *
     * @param {number[]} triangle Triangle vertex indices.
     * @param {Set<string>} boundaryEdgeKeys Constrained boundary-link keys.
     * @param {number[][]} positions Triangulation UV positions.
     * @returns {number[]} Rotated triangle indices.
     * @private
     */
    static #rotateSingleBoundaryLink(triangle, boundaryEdgeKeys, positions) {
        const constrainedEdgeOffsets = []
        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
            if (boundaryEdgeKeys.has(CandidateTriangleWalk.edgeKey(triangle[edgeIndex], triangle[(edgeIndex + 1) % 3]))) {
                constrainedEdgeOffsets.push(edgeIndex)
            }
        }

        if (constrainedEdgeOffsets.length !== 1) {
            return triangle
        }

        const constrainedOffset = constrainedEdgeOffsets[0]
        const firstConstrainedIndex = triangle[constrainedOffset]
        const secondConstrainedIndex = triangle[(constrainedOffset + 1) % 3]
        const freeIndex = triangle[(constrainedOffset + 2) % 3]
        const sideOrientedTriangle = CandidateTriangleWalk.#rotateRectangularBoundarySide(
            freeIndex,
            firstConstrainedIndex,
            secondConstrainedIndex,
            positions
        )
        if (sideOrientedTriangle) {
            return sideOrientedTriangle
        }

        const firstDistance = CandidateTriangleWalk.#squaredUvDistance(positions?.[freeIndex], positions?.[firstConstrainedIndex])
        const secondDistance = CandidateTriangleWalk.#squaredUvDistance(positions?.[freeIndex], positions?.[secondConstrainedIndex])
        if (!Number.isFinite(firstDistance) || !Number.isFinite(secondDistance)) {
            return triangle
        }

        return firstDistance > secondDistance
            ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
            : [firstConstrainedIndex, secondConstrainedIndex, freeIndex]
    }

    /**
     * Rotates a triangle with one frontier link according to the rectangular side orientation.
     *
     * Rectangular frontiers seed bottom links in increasing U, top links in decreasing U, left
     * links in decreasing V, and right links in increasing V. Preserving that side-local orientation
     * keeps deflection-control link midpoint candidates in the same order on high-aspect B-spline
     * boundary fans.
     *
     * @param {number} freeIndex Free vertex index.
     * @param {number} firstConstrainedIndex First constrained edge vertex.
     * @param {number} secondConstrainedIndex Second constrained edge vertex.
     * @param {number[][]} positions Triangulation UV positions.
     * @returns {number[]|null} Rotated triangle or `null` when the constrained edge is not a bbox side.
     * @private
     */
    static #rotateRectangularBoundarySide(freeIndex, firstConstrainedIndex, secondConstrainedIndex, positions) {
        const first = positions?.[firstConstrainedIndex]
        const second = positions?.[secondConstrainedIndex]
        if (!Array.isArray(first) || !Array.isArray(second) || !Array.isArray(positions) || positions.length < 3) {
            return null
        }

        const uValues = positions.map((uv) => uv?.[0]).filter(Number.isFinite)
        const vValues = positions.map((uv) => uv?.[1]).filter(Number.isFinite)
        if (uValues.length < 3 || vValues.length < 3) {
            return null
        }

        const uMin = Math.min(...uValues)
        const uMax = Math.max(...uValues)
        const vMin = Math.min(...vValues)
        const vMax = Math.max(...vValues)
        const tolerance = Math.max(1e-7, (Math.abs(uMax - uMin) + Math.abs(vMax - vMin)) * 1e-8)
        if (Math.abs(first[1] - vMin) <= tolerance && Math.abs(second[1] - vMin) <= tolerance) {
            return first[0] <= second[0]
                ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
                : [freeIndex, secondConstrainedIndex, firstConstrainedIndex]
        }
        if (Math.abs(first[1] - vMax) <= tolerance && Math.abs(second[1] - vMax) <= tolerance) {
            return first[0] >= second[0]
                ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
                : [freeIndex, secondConstrainedIndex, firstConstrainedIndex]
        }
        if (Math.abs(first[0] - uMin) <= tolerance && Math.abs(second[0] - uMin) <= tolerance) {
            return first[1] >= second[1]
                ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
                : [freeIndex, secondConstrainedIndex, firstConstrainedIndex]
        }
        if (Math.abs(first[0] - uMax) <= tolerance && Math.abs(second[0] - uMax) <= tolerance) {
            return first[1] <= second[1]
                ? [freeIndex, firstConstrainedIndex, secondConstrainedIndex]
                : [freeIndex, secondConstrainedIndex, firstConstrainedIndex]
        }

        return null
    }

    /**
     * Computes one squared UV distance.
     *
     * @param {number[]|null|undefined} first First UV.
     * @param {number[]|null|undefined} second Second UV.
     * @returns {number} Squared UV distance.
     * @private
     */
    static #squaredUvDistance(first, second) {
        if (!Array.isArray(first) || !Array.isArray(second)) {
            return Number.NaN
        }

        return (first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2
    }
}
