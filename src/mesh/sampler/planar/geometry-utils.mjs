import { CircularBoundGeometry } from '../geometry/working-point.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { createUvNodeRegistry } from '../triangulation/mutable-triangle-edge-index.mjs'

/** Smallest area of a polygon compared with its bounding rectangle. Rounding errors stay below it. */
const RELATIVE_AREA_TOLERANCE = 1e-9

/** Classifies and joins loops in the planar face parameter space. */
export class PlanarGeometry {
    /**
     * Computes orient planar sample winding for geometry utils.
     * @param {{ positions: number[][], normals: number[][], indices: number[], preserveUnusedVertices: boolean }} sample Input sample supplying `positions`, `indices`.
     * @param {number[]} normal Normal used by the operation.
     * @returns {object} Value.
     */
    static orientSampleWinding(sample, normal) {
        return {
            ...sample,
            indices: PlanarGeometry.orientIndices(sample.positions, sample.indices, normal)
        }
    }

    /**
     * Returns planar triangle indices aligned with the oriented face normal.
     *
     * @param {number[][]} positions Sampled face positions.
     * @param {number[]} indices Triangle indices.
     * @param {number[]} normal Oriented face normal.
     * @returns {number[]} Triangle indices with corrected winding.
     * @internal
     */
    static orientIndices(positions, indices, normal) {
        const winding = PlanarGeometry.#triangleWinding(positions, indices, normal)
        if (winding >= 0) {
            return indices
        }

        const reversed = []
        for (let index = 0; index < indices.length; index += 3) {
            reversed.push(indices[index], indices[index + 2], indices[index + 1])
        }
        return reversed
    }

    /**
     * Measures whether the first non-degenerate planar triangle follows the oriented face normal.
     *
     * @param {number[][]} positions Sampled face positions.
     * @param {number[]} indices Triangle indices.
     * @param {number[]} normal Oriented face normal.
     * @returns {number} Positive when aligned, negative when reversed, and zero when no non-degenerate triangle exists.
     * @private
     */
    static #triangleWinding(positions, indices, normal) {
        for (let index = 0; index < indices.length; index += 3) {
            const first = positions[indices[index]]
            const second = positions[indices[index + 1]]
            const third = positions[indices[index + 2]]
            const edgeA = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
            const edgeB = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
            const cross = [
                edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1],
                edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2],
                edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]
            ]
            const dot = cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2]
            if (Math.abs(dot) > 1e-9) {
                return dot
            }
        }

        return 0
    }

    /**
     * Creates an array of duplicated normals.
     *
     * @param {number} count Number of normals to create.
     * @param {number[]} normal Normal vector to copy.
     * @returns {number[][]} Repeated normal vectors.
     * @internal
     */
    static createRepeatedNormals(count, normal) {
        return Array.from({ length: count }, () => normal.slice())
    }

    /**
     * Returns an empty face sample.
     *
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Empty sample.
     * @internal
     */
    static createEmptySample() {
        return {
            positions: [],
            normals: [],
            indices: []
        }
    }

    /**
     * Compares two points with a small tolerance.
     *
     * @param {number[]|null} a First point.
     * @param {number[]|null} b Second point.
     * @returns {boolean} `true` when the points are equal within tolerance.
     * @internal
     */
    static pointsEqual(a, b) {
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => Math.abs(value - b[index]) < 1e-9)
    }

    /**
     * Collects the active boundary segments crossing one vertical sweep line.
     *
     * @param {Array<{position: number[], uv: number[]}[]>} loops Sampled planar loops.
     * @param {number} xValue Sweep-line x coordinate.
     * @returns {{start: object, end: object, mid: object}[]} Crossing segments.
     * @internal
     */
    static collectSweepIntersections(loops, xValue) {
        const intersections = []
        for (const loop of loops) {
            for (let sampleIndex = 0; sampleIndex < loop.length; sampleIndex += 1) {
                const start = loop[sampleIndex]
                const end = loop[(sampleIndex + 1) % loop.length]
                const startX = start.uv[0]
                const endX = end.uv[0]
                const crossesSweep = (startX <= xValue + 1e-9 && endX > xValue + 1e-9) || (endX <= xValue + 1e-9 && startX > xValue + 1e-9)
                if (!crossesSweep) {
                    continue
                }
                intersections.push({
                    start,
                    end,
                    mid: PlanarGeometry.interpolateSegmentAtX(start, end, xValue)
                })
            }
        }
        return intersections
    }

    /**
     * Interpolates one sampled loop segment at a specific x coordinate in UV space.
     *
     * @param {{position: number[], uv: number[]}} start Segment start sample.
     * @param {{position: number[], uv: number[]}} end Segment end sample.
     * @param {number} xValue Target x coordinate.
     * @returns {{position: number[], uv: number[]}} Interpolated sample.
     * @internal
     */
    static interpolateSegmentAtX(start, end, xValue) {
        const deltaX = end.uv[0] - start.uv[0]
        if (Math.abs(deltaX) < 1e-9) {
            return {
                position: start.position.slice(),
                uv: [xValue, start.uv[1]]
            }
        }

        const t = (xValue - start.uv[0]) / deltaX
        return PlanarGeometry.#interpolateSample(start, end, t)
    }

    /**
     * Quantizes one coordinate so sweep slabs remain stable under floating-point noise.
     *
     * @param {number} value UV coordinate.
     * @returns {string} Stable rounded coordinate.
     * @internal
     */
    static roundedCoordinate(value) {
        const rounded = Number(value).toFixed(9)
        return rounded === '-0.000000000' ? '0.000000000' : rounded
    }

    /**
     * Reorients a sampled loop to the requested winding direction in UV space.
     *
     * @param {{position: number[], uv: number[]}[]} samples Loop samples.
     * @param {number} winding Positive for counter-clockwise, negative for clockwise.
     * @returns {{position: number[], uv: number[]}[]} Reoriented loop samples.
     * @internal
     */
    static orientLoopSamples(samples, winding) {
        const loop = samples.slice()
        if (loop.length < 3) {
            return loop
        }

        const area = PlanarGeometry.signedArea2D(loop.map((sample) => sample.uv))
        if ((winding > 0 && area < 0) || (winding < 0 && area > 0)) {
            loop.reverse()
        }
        return loop
    }

    /**
     * Bridges one or more inner loops into a single simple outer loop for ear clipping.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Outer boundary loop.
     * @param {Array<{position: number[], uv: number[]}[]>} innerLoops Inner void loops.
     * @param {{preserveNearEdgeIntersections?: boolean}} [options] Hole-bridge insertion options.
     * @returns {{position: number[], uv: number[], bridgeConnectorEdge?: boolean}[]} Hole-free polygon path.
     * @internal
     */
    static mergeLoops(outerLoop, innerLoops, options = {}) {
        let merged = outerLoop.slice()
        const sortedHoles = innerLoops
            .map((loop) => ({ loop, leftmostIndex: PlanarGeometry.#indexOfLeftmostUv(loop) }))
            .sort((left, right) => left.loop[left.leftmostIndex].uv[0] - right.loop[right.leftmostIndex].uv[0])

        for (const { loop, leftmostIndex } of sortedHoles) {
            const bridge = PlanarGeometry.#insertBridgePoint(merged, loop[leftmostIndex], options)
            if (!bridge) {
                return []
            }

            merged = bridge.loop
            const rotatedHole = PlanarGeometry.#rotateLoop(loop, leftmostIndex)
            const bridgeVertex = merged[bridge.index]
            merged = [
                ...merged.slice(0, bridge.index),
                PlanarGeometry.#cloneBridgeConnectorStart(bridgeVertex),
                ...rotatedHole,
                PlanarGeometry.#cloneBridgeConnectorStart(rotatedHole[0]),
                bridgeVertex,
                ...merged.slice(bridge.index + 1)
            ]
        }

        return merged
    }

    /**
     * Clones one sample and marks its outgoing edge as an artificial hole bridge.
     *
     * Later holes should find bridge targets on real classifier boundary edges, not on synthetic
     * connector edges added only to produce a simple polygon for triangulation.
     *
     * @param {{position: number[], uv: number[]}} sample Sample whose outgoing edge is synthetic.
     * @returns {{position: number[], uv: number[], bridgeConnectorEdge: boolean}} Marked sample clone.
     * @private
     */
    static #cloneBridgeConnectorStart(sample) {
        return {
            ...sample,
            position: sample.position.slice(),
            uv: sample.uv.slice(),
            bridgeConnectorEdge: true
        }
    }

    /**
     * Resolves the mesh-visible sample for a bridged planar-loop vertex.
     *
     * Intersections inserted on artificial bridge connectors keep the triangulation polygon simple, but
     * they are not classifier boundary vertices. Collapse them back to the nearest connector
     * endpoint when emitting the final mesh.
     *
     * @param {{position: number[], uv: number[], bridgeConnectorIntersection?: boolean, bridgeCollapsePosition?: number[], bridgeCollapseUv?: number[]}} sample Bridged loop sample.
     * @returns {{position: number[], uv: number[]}} Mesh-visible sample.
     * @internal
     */
    static resolveBridgeOutputSample(sample) {
        if (sample?.bridgeConnectorIntersection !== true) {
            return sample
        }

        return {
            ...sample,
            position: sample.bridgeCollapsePosition ?? sample.position,
            uv: sample.bridgeCollapseUv ?? sample.uv
        }
    }

    /**
     * Inserts the horizontal bridge point where a hole connects to the current outer polygon.
     *
     * @param {{position: number[], uv: number[], bridgeConnectorEdge?: boolean}[]} polygon Current merged polygon.
     * @param {{position: number[], uv: number[]}} holeSample Selected hole sample.
     * @param {{preserveNearEdgeIntersections?: boolean}} [options] Hole-bridge insertion options.
     * @returns {{loop: {position: number[], uv: number[]}[], index: number}|null} Updated polygon and bridge index.
     * @private
     */
    static #insertBridgePoint(polygon, holeSample, options = {}) {
        const holeVertex = holeSample.uv
        let bestEdgeIndex = -1
        let bestT = 0
        let bestDistance = Infinity

        for (let edgeIndex = 0; edgeIndex < polygon.length; edgeIndex += 1) {
            const start = polygon[edgeIndex].uv
            const end = polygon[(edgeIndex + 1) % polygon.length].uv
            const intersection = PlanarGeometry.#horizontalRayIntersection(holeVertex, start, end)
            if (!intersection || intersection.x > holeVertex[0] + 1e-9) {
                continue
            }
            const distance = holeVertex[0] - intersection.x
            if (distance < bestDistance) {
                bestEdgeIndex = edgeIndex
                bestT = intersection.t
                bestDistance = distance
            }
        }

        if (bestEdgeIndex === -1) {
            return null
        }

        const startSample = polygon[bestEdgeIndex]
        const endSample = polygon[(bestEdgeIndex + 1) % polygon.length]
        if (options.preserveNearEdgeIntersections && bestT > 1e-9 && bestT < 0.02) {
            const bridgeSample = PlanarGeometry.#markBridgeConnectorIntersection(
                PlanarGeometry.#interpolateSample(startSample, endSample, bestT),
                startSample,
                endSample
            )
            return {
                loop: [...polygon.slice(0, bestEdgeIndex + 1), bridgeSample, ...polygon.slice(bestEdgeIndex + 1)],
                index: bestEdgeIndex + 1
            }
        }
        if (bestT <= 1e-9) {
            return {
                loop: polygon,
                index: bestEdgeIndex
            }
        }
        if (bestT >= 1 - 1e-9) {
            return {
                loop: polygon,
                index: (bestEdgeIndex + 1) % polygon.length
            }
        }

        const candidateIndices = [bestEdgeIndex, (bestEdgeIndex + 1) % polygon.length].sort((leftIndex, rightIndex) =>
            PlanarGeometry.#compareBridgeVertexCandidates(polygon, holeVertex, leftIndex, rightIndex)
        )
        for (const candidateIndex of candidateIndices) {
            if (PlanarGeometry.#isVisibleBridgeVertex(polygon, holeVertex, candidateIndex)) {
                return {
                    loop: polygon,
                    index: candidateIndex
                }
            }
        }

        const bridgeSample = PlanarGeometry.#markBridgeConnectorIntersection(
            PlanarGeometry.#interpolateSample(startSample, endSample, bestT),
            startSample,
            endSample
        )
        return {
            loop: [...polygon.slice(0, bestEdgeIndex + 1), bridgeSample, ...polygon.slice(bestEdgeIndex + 1)],
            index: bestEdgeIndex + 1
        }
    }

    /**
     * Marks an inserted bridge sample when it lies on an artificial connector edge.
     *
     * @param {{position: number[], uv: number[]}} sample Inserted bridge sample.
     * @param {{position: number[], uv: number[], bridgeConnectorEdge?: boolean}} start Connector edge start sample.
     * @param {{position: number[], uv: number[]}} end Connector edge end sample.
     * @returns {{position: number[], uv: number[], bridgeConnectorIntersection?: boolean, bridgeCollapsePosition?: number[], bridgeCollapseUv?: number[]}} Marked sample.
     * @private
     */
    static #markBridgeConnectorIntersection(sample, start, end) {
        if (start.bridgeConnectorEdge !== true) {
            return sample
        }

        const collapseTarget =
            PlanarGeometry.squaredDistance2D(sample.uv, start.uv) <= PlanarGeometry.squaredDistance2D(sample.uv, end.uv) ? start : end
        return {
            ...sample,
            bridgeConnectorIntersection: true,
            bridgeCollapsePosition: collapseTarget.position.slice(),
            bridgeCollapseUv: collapseTarget.uv.slice()
        }
    }

    /**
     * Rotates a closed loop so the requested vertex becomes the first element.
     *
     * @param {{position: number[], uv: number[]}[]} loop Loop samples.
     * @param {number} startIndex Target first index.
     * @returns {{position: number[], uv: number[]}[]} Rotated loop samples.
     * @private
     */
    static #rotateLoop(loop, startIndex) {
        return [...loop.slice(startIndex), ...loop.slice(0, startIndex)]
    }

    /**
     * Orders two existing polygon vertices by how suitable they are as a hole bridge target.
     *
     * Prefer visible vertices that stay on or left of the hole ray, then favor the closer/larger-X
     * candidate so circular boundaries reuse existing samples instead of inserting extra bridge points.
     *
     * @param {{position: number[], uv: number[]}[]} polygon Current merged polygon.
     * @param {number[]} holeVertex Selected hole UV vertex.
     * @param {number} leftIndex First candidate polygon index.
     * @param {number} rightIndex Second candidate polygon index.
     * @returns {number} Sort order compatible with `Array.prototype.sort()`.
     * @private
     */
    static #compareBridgeVertexCandidates(polygon, holeVertex, leftIndex, rightIndex) {
        const left = polygon[leftIndex].uv
        const right = polygon[rightIndex].uv
        const leftPenalty = left[0] > holeVertex[0] + 1e-9 ? 1 : 0
        const rightPenalty = right[0] > holeVertex[0] + 1e-9 ? 1 : 0
        if (leftPenalty !== rightPenalty) {
            return leftPenalty - rightPenalty
        }

        const leftDistance = Math.abs(holeVertex[0] - left[0])
        const rightDistance = Math.abs(holeVertex[0] - right[0])
        if (Math.abs(leftDistance - rightDistance) > 1e-9) {
            return leftDistance - rightDistance
        }

        return right[0] - left[0]
    }

    /**
     * Tests whether one existing polygon vertex can serve as a non-crossing bridge endpoint.
     *
     * @param {{position: number[], uv: number[]}[]} polygon Current merged polygon.
     * @param {number[]} holeVertex Selected hole UV vertex.
     * @param {number} candidateIndex Candidate polygon vertex index.
     * @returns {boolean} `true` when the bridge segment stays inside the polygon outline.
     * @private
     */
    static #isVisibleBridgeVertex(polygon, holeVertex, candidateIndex) {
        const candidate = polygon[candidateIndex]?.uv
        if (!candidate || PlanarGeometry.pointsEqual(candidate, holeVertex)) {
            return false
        }

        const midpoint = [(holeVertex[0] + candidate[0]) / 2, (holeVertex[1] + candidate[1]) / 2]
        if (
            !PlanarGeometry.pointInsidePolygon(
                midpoint,
                polygon.map((sample) => sample.uv)
            )
        ) {
            return false
        }

        for (let edgeIndex = 0; edgeIndex < polygon.length; edgeIndex += 1) {
            const nextIndex = (edgeIndex + 1) % polygon.length
            if (edgeIndex === candidateIndex || nextIndex === candidateIndex) {
                continue
            }

            const start = polygon[edgeIndex].uv
            const end = polygon[nextIndex].uv
            if (PlanarGeometry.#segmentsIntersect2D(holeVertex, candidate, start, end)) {
                return false
            }
        }

        return true
    }

    /**
     * Finds the leftmost UV vertex in a loop, using the smallest Y as a tiebreaker.
     *
     * @param {{position: number[], uv: number[]}[]} loop Loop samples.
     * @returns {number} Vertex index.
     * @private
     */
    static #indexOfLeftmostUv(loop) {
        let bestIndex = 0
        for (let index = 1; index < loop.length; index += 1) {
            const current = loop[index].uv
            const best = loop[bestIndex].uv
            if (current[0] < best[0] || (Math.abs(current[0] - best[0]) < 1e-9 && current[1] < best[1])) {
                bestIndex = index
            }
        }
        return bestIndex
    }

    /**
     * Tests whether one point lies inside or on the boundary of a simple polygon.
     *
     * @param {number[]} point Query point in UV coordinates.
     * @param {number[][]} polygon Polygon UV vertices.
     * @returns {boolean} `true` when the point lies inside the polygon.
     * @internal
     */
    static pointInsidePolygon(point, polygon) {
        return PlanarGeometry.classifyPointAgainstPolygon2DCode(point, polygon) !== 0
    }

    /**
     * Classifies one point without allocating a result object.
     *
     * @param {number[]} point Query point in UV coordinates.
     * @param {number[][]} polygon Polygon UV vertices.
     * @returns {0|1|2} Zero outside, one strictly inside, or two on the boundary.
     * @internal
     */
    static classifyPointAgainstPolygon2DCode(point, polygon) {
        let inside = false
        for (let index = 0, previousIndex = polygon.length - 1; index < polygon.length; previousIndex = index, index += 1) {
            const current = polygon[index]
            const previous = polygon[previousIndex]
            if (PlanarGeometry.pointOnSegment2D(point, previous, current)) {
                return 2
            }

            const intersects =
                current[1] > point[1] !== previous[1] > point[1] &&
                point[0] <= ((previous[0] - current[0]) * (point[1] - current[1])) / (previous[1] - current[1]) + current[0]
            if (intersects) {
                inside = !inside
            }
        }

        return inside ? 1 : 0
    }

    /**
     * Computes the signed area of a 2D polygon.
     *
     * @param {number[][]} vertices 2D polygon vertices.
     * @returns {number} Signed polygon area.
     * @internal
     */
    static signedArea2D(vertices) {
        if (vertices.length < 3) {
            return 0
        }
        // Coordinates relative to the first vertex keep the digits of a small polygon far away from the origin.
        const [originX, originY] = vertices[0]
        let area = 0
        for (let index = 2; index < vertices.length; index += 1) {
            const previous = vertices[index - 1]
            const current = vertices[index]
            area += (previous[0] - originX) * (current[1] - originY) - (current[0] - originX) * (previous[1] - originY)
        }
        return area / 2
    }

    /**
     * Finds out in which direction a polygon runs around its area.
     *
     * A polygon that returns on its own way encloses nothing, and the loops of a symmetrical crossing cancel each other. Then the
     * signed area has the sign of a rounding error.
     * @param {number[][]} vertices 2D polygon vertices.
     * @returns {-1|0|1} 1 for counterclockwise, -1 for clockwise and 0 for a polygon without an area.
     */
    static resolveDirection(vertices) {
        let [lowX, lowY, highX, highY] = [Infinity, Infinity, -Infinity, -Infinity]
        for (const [x, y] of vertices) {
            lowX = Math.min(lowX, x)
            lowY = Math.min(lowY, y)
            highX = Math.max(highX, x)
            highY = Math.max(highY, y)
        }
        const area = PlanarGeometry.signedArea2D(vertices)
        return Math.abs(area) <= RELATIVE_AREA_TOLERANCE * (highX - lowX) * (highY - lowY) ? 0 : Math.sign(area)
    }

    /**
     * Finds the horizontal-line intersection point between one hole vertex row and a polygon edge.
     *
     * @param {number[]} point Hole vertex UV.
     * @param {number[]} start Edge start.
     * @param {number[]} end Edge end.
     * @returns {{x: number, t: number}|null} Intersection data or `null`.
     * @private
     */
    static #horizontalRayIntersection(point, start, end) {
        const minY = Math.min(start[1], end[1])
        const maxY = Math.max(start[1], end[1])
        if (point[1] < minY - 1e-9 || point[1] > maxY + 1e-9) {
            return null
        }

        if (Math.abs(start[1] - end[1]) < 1e-9) {
            const x = Math.abs(point[0] - start[0]) <= Math.abs(point[0] - end[0]) ? start[0] : end[0]
            const t = Math.abs(x - start[0]) < 1e-9 ? 0 : 1
            return { x, t }
        }

        const t = (point[1] - start[1]) / (end[1] - start[1])
        if (t < -1e-9 || t > 1 + 1e-9) {
            return null
        }

        return {
            x: start[0] + (end[0] - start[0]) * t,
            t
        }
    }

    /**
     * Tests whether two 2D segments intersect away from their shared endpoints.
     *
     * @param {number[]} startA First segment start.
     * @param {number[]} endA First segment end.
     * @param {number[]} startB Second segment start.
     * @param {number[]} endB Second segment end.
     * @returns {boolean} `true` when the segments intersect.
     * @private
     */
    static #segmentsIntersect2D(startA, endA, startB, endB) {
        if (
            PlanarGeometry.pointsEqual(startA, startB) ||
            PlanarGeometry.pointsEqual(startA, endB) ||
            PlanarGeometry.pointsEqual(endA, startB) ||
            PlanarGeometry.pointsEqual(endA, endB)
        ) {
            return false
        }

        const orientationA = PlanarGeometry.signedTriangleArea2D(startA, endA, startB)
        const orientationB = PlanarGeometry.signedTriangleArea2D(startA, endA, endB)
        const orientationC = PlanarGeometry.signedTriangleArea2D(startB, endB, startA)
        const orientationD = PlanarGeometry.signedTriangleArea2D(startB, endB, endA)

        if (
            (Math.abs(orientationA) < 1e-9 && PlanarGeometry.pointOnSegment2D(startB, startA, endA)) ||
            (Math.abs(orientationB) < 1e-9 && PlanarGeometry.pointOnSegment2D(endB, startA, endA)) ||
            (Math.abs(orientationC) < 1e-9 && PlanarGeometry.pointOnSegment2D(startA, startB, endB)) ||
            (Math.abs(orientationD) < 1e-9 && PlanarGeometry.pointOnSegment2D(endA, startB, endB))
        ) {
            return true
        }

        return orientationA > 0 !== orientationB > 0 && orientationC > 0 !== orientationD > 0
    }

    /**
     * Tests whether one point lies on a 2D segment within tolerance.
     *
     * @param {number[]} point Query point.
     * @param {number[]} start Segment start.
     * @param {number[]} end Segment end.
     * @returns {boolean} `true` when the point lies on the segment.
     * @internal
     */
    static pointOnSegment2D(point, start, end) {
        if (Math.abs(PlanarGeometry.signedTriangleArea2D(start, end, point)) > 1e-9) {
            return false
        }

        return (
            point[0] >= Math.min(start[0], end[0]) - 1e-9 &&
            point[0] <= Math.max(start[0], end[0]) + 1e-9 &&
            point[1] >= Math.min(start[1], end[1]) - 1e-9 &&
            point[1] <= Math.max(start[1], end[1]) + 1e-9
        )
    }

    /**
     * Computes the signed 2D area of one triangle.
     *
     * @param {number[]} a First vertex.
     * @param {number[]} b Second vertex.
     * @param {number[]} c Third vertex.
     * @returns {number} Signed doubled triangle area.
     * @internal
     */
    static signedTriangleArea2D(a, b, c) {
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    }

    /**
     * Interpolates a sampled loop vertex along one polygon edge.
     *
     * @param {{position: number[], uv: number[]}} start Edge start sample.
     * @param {{position: number[], uv: number[]}} end Edge end sample.
     * @param {number} t Edge interpolation factor.
     * @returns {{position: number[], uv: number[]}} Interpolated sample.
     * @private
     */
    static #interpolateSample(start, end, t) {
        return {
            position: start.position.map((value, index) => CircularBoundGeometry.lerp(value, end.position[index], t)),
            uv: start.uv.map((value, index) => CircularBoundGeometry.lerp(value, end.uv[index], t))
        }
    }

    /**
     * Returns the squared distance between two 2D points.
     *
     * @param {number[]} a First point.
     * @param {number[]} b Second point.
     * @returns {number} Squared distance.
     * @internal
     */
    static squaredDistance2D(a, b) {
        const dx = a[0] - b[0]
        const dy = a[1] - b[1]
        return dx * dx + dy * dy
    }

    /**
     * Returns the squared distance between two 3D points.
     *
     * @param {number[]} a First point.
     * @param {number[]} b Second point.
     * @returns {number} Squared distance.
     * @internal
     */
    static squaredDistance3D(a, b) {
        const dx = a[0] - b[0]
        const dy = a[1] - b[1]
        const dz = a[2] - b[2]
        return dx * dx + dy * dy + dz * dz
    }
}

/**
 * Builds the face-local pcurve sampling settings used by planar B-spline classifiers.
 *
 * The mesher tessellates the topological edge with the placed occurrence's edge budget, then evaluates
 * the current face's pcurve without importing another owner's edge overrides.
 *
 * @param {{linearDeflection?: number, minimumCurveLength?: number}} settings Meshing settings.
 * @returns {object} Settings for planar classifier pcurve sampling.
 */
export function buildPlanarBsplinePcurveSamplingSettings(settings) {
    const edgeSamplingSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    return {
        ...edgeSamplingSettings,
        edgePointOverrides: new Map(),
        edgeOwnerSamplingInputs: new Map()
    }
}

/**
 * Creates the plane frontier registry in the scaled UV basis for node insertion.
 * Surface parameter subdivision computes tolerance from the stored face tolerance and the
 * full classifier range before mesh generation registers any boundary point.
 * @param {object|null} rangeScale Planar classifier range and sampled metric.
 * @param {object} [settings={}] Working-unit settings and optional stored face tolerance.
 * @returns {{register: function(number[]): number, replaySquaredTolerance: number}} Registry accepting planar pcurve UVs.
 */
export function createPlanarNodeRegistry(rangeScale, settings = {}) {
    const coordinateScale = Number(settings.lengthUnitScale) > 0 ? Number(settings.lengthUnitScale) : 1
    const rangeU = rangeScale?.rangeU ?? [0, 0]
    const rangeV = rangeScale?.rangeV ?? [0, 0]
    const deltaU = rangeScale?.gridStepU ?? rangeScale?.deltaU ?? 1
    const deltaV = rangeScale?.gridStepV ?? rangeScale?.deltaV ?? 1
    // STEP face transfer initializes the face with linear tolerance.
    // The face tolerance is independent of edge and vertex tolerance maxima.
    const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const resolution = faceTolerance * 1.1
    const toleranceU = Math.max(Math.min(1e-5, resolution), 1e-7 * (rangeU[1] - rangeU[0]) * coordinateScale)
    const toleranceV = Math.max(Math.min(1e-5, resolution), 1e-7 * (rangeV[1] - rangeV[0]) * coordinateScale)
    const scaledToleranceU = toleranceU / deltaU
    const scaledToleranceV = toleranceV / deltaV
    const registry = createUvNodeRegistry(scaledToleranceU, scaledToleranceV, {
        cellSizeU: (14 * toleranceU) / deltaU,
        cellSizeV: (14 * toleranceV) / deltaV
    })
    return {
        // Node insertion installs both scaled coordinate tolerances;
        // Delaunay insertion sums their squares for containment tests, independently
        // of the registry's axis-specific coincidence and cell-size checks.
        replaySquaredTolerance: scaledToleranceU * scaledToleranceU + scaledToleranceV * scaledToleranceV,
        /**
         * Registers one pcurve point after the plane range transformation.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {number} Value.
         */
        register(uv) {
            return registry.register([((uv[0] - rangeU[0]) * coordinateScale) / deltaU, ((uv[1] - rangeV[0]) * coordinateScale) / deltaV])
        }
    }
}
