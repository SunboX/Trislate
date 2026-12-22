import { InverseTrigonometry } from '../../../../brep/surfaces/analytic/numeric/inverse-trigonometry.mjs'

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
