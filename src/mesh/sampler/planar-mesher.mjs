/** Projects planar loops and triangulates their polygon interiors. */
export class PlanarMesher {
    /**
     * Triangulates a simple planar polygon with deterministic ear clipping.
     *
     * @param {number[][]} vertices Polygon vertices in face order.
     * @param {?number[]} [normal=null] Optional face normal used for projection.
     * @returns {{indices: number[]}} Triangle indices into the original vertex list.
     */
    static triangulate(vertices, normal = null) {
        if (!Array.isArray(vertices) || vertices.length < 3) {
            return {
                indices: []
            }
        }

        const projectedVertices = PlanarMesher.#projectVerticesToPlane(vertices, normal)
        const polygonArea = PlanarMesher.#signedPolygonArea(projectedVertices)
        if (Math.abs(polygonArea) < 1e-9) {
            return {
                indices: []
            }
        }

        const remainingIndices = vertices.map((unusedVertex, vertexIndex) => vertexIndex)
        const winding = polygonArea > 0 ? 1 : -1
        const indices = []

        while (remainingIndices.length > 3) {
            let earFound = false
            for (let vertexOffset = 0; vertexOffset < remainingIndices.length; vertexOffset += 1) {
                const previousIndex = remainingIndices[(vertexOffset + remainingIndices.length - 1) % remainingIndices.length]
                const currentIndex = remainingIndices[vertexOffset]
                const nextIndex = remainingIndices[(vertexOffset + 1) % remainingIndices.length]

                if (!PlanarMesher.#isEarTriangle(previousIndex, currentIndex, nextIndex, remainingIndices, projectedVertices, winding)) {
                    continue
                }

                indices.push(previousIndex, currentIndex, nextIndex)
                remainingIndices.splice(vertexOffset, 1)
                earFound = true
                break
            }

            if (!earFound) {
                return {
                    indices: []
                }
            }
        }

        indices.push(remainingIndices[0], remainingIndices[1], remainingIndices[2])

        return {
            indices
        }
    }

    /**
     * Projects 3D polygon vertices into the dominant 2D plane.
     *
     * @private
     * @param {number[][]} vertices Polygon vertices.
     * @param {?number[]} normal Optional face normal.
     * @returns {number[][]} Projected 2D vertices.
     */
    static #projectVerticesToPlane(vertices, normal) {
        const axis = PlanarMesher.#dominantAxisIndex(normal ?? PlanarMesher.#computePolygonNormal(vertices))
        return vertices.map((vertex) => PlanarMesher.#projectVertex(vertex, axis))
    }

    /**
     * @private Computes an unnormalized polygon normal.
     * @param {number[][]} vertices Vertices used by the operation.
     * @returns {number[]} Polygon normal.
     */
    static #computePolygonNormal(vertices) {
        const normal = [0, 0, 0]
        for (let vertexIndex = 0; vertexIndex < vertices.length; vertexIndex += 1) {
            const current = vertices[vertexIndex]
            const next = vertices[(vertexIndex + 1) % vertices.length]
            normal[0] += (current[1] - next[1]) * (current[2] + next[2])
            normal[1] += (current[2] - next[2]) * (current[0] + next[0])
            normal[2] += (current[0] - next[0]) * (current[1] + next[1])
        }
        return normal
    }

    /**
     * @private Chooses the axis with the largest normal component for projection.
     * @param {number[]} normal Normal used by the operation.
     * @returns {number} Value.
     */
    static #dominantAxisIndex(normal) {
        const absoluteNormal = normal.map((value) => Math.abs(Number(value) || 0))
        let dominantAxis = 0
        for (let axisIndex = 1; axisIndex < absoluteNormal.length; axisIndex += 1) {
            if (absoluteNormal[axisIndex] > absoluteNormal[dominantAxis]) {
                dominantAxis = axisIndex
            }
        }
        return dominantAxis
    }

    /**
     * @private Drops the dominant axis to build 2D polygon coordinates.
     * @param {number[]} vertex Vertex used by the operation.
     * @param {number} axis Axis used by the operation.
     * @returns {number[]} Value produced by the current vertex.
     */
    static #projectVertex(vertex, axis) {
        switch (axis) {
            case 0:
                return [vertex[1], vertex[2]]
            case 1:
                return [vertex[0], vertex[2]]
            default:
                return [vertex[0], vertex[1]]
        }
    }

    /**
     * @private Computes the signed area of a 2D polygon.
     * @param {number[][]} vertices Vertices used by the operation.
     * @returns {number} Value.
     */
    static #signedPolygonArea(vertices) {
        let area = 0
        for (let vertexIndex = 0; vertexIndex < vertices.length; vertexIndex += 1) {
            const current = vertices[vertexIndex]
            const next = vertices[(vertexIndex + 1) % vertices.length]
            area += current[0] * next[1] - next[0] * current[1]
        }
        return area / 2
    }

    /**
     * @private Tests whether a candidate vertex triplet is a valid ear.
     * @param {number} previousIndex Index or identity for previous.
     * @param {number} currentIndex Index or identity for current.
     * @param {number} nextIndex Index or identity for next.
     * @param {number[]} remainingIndices Remaining indices used by the operation.
     * @param {number[][]} projectedVertices Projected vertices used by the operation.
     * @param {number} winding Winding used by the operation.
     * @returns {boolean} Whether the input meets the ear triangle condition.
     */
    static #isEarTriangle(previousIndex, currentIndex, nextIndex, remainingIndices, projectedVertices, winding) {
        const previous = projectedVertices[previousIndex]
        const current = projectedVertices[currentIndex]
        const next = projectedVertices[nextIndex]
        const signedArea = PlanarMesher.#signedTriangleArea(previous, current, next)
        if (winding * signedArea <= 1e-9) {
            return false
        }

        for (const vertexIndex of remainingIndices) {
            if (vertexIndex === previousIndex || vertexIndex === currentIndex || vertexIndex === nextIndex) {
                continue
            }

            const candidate = projectedVertices[vertexIndex]
            // Hole-bridged polygons intentionally duplicate the bridge endpoints at multiple indices.
            // Those duplicates do not invalidate the ear and should not be treated as interior vertices.
            if (
                PlanarMesher.#pointsEqual2D(candidate, previous) ||
                PlanarMesher.#pointsEqual2D(candidate, current) ||
                PlanarMesher.#pointsEqual2D(candidate, next)
            ) {
                continue
            }

            if (PlanarMesher.#pointInTriangle(candidate, previous, current, next, winding)) {
                return false
            }
        }

        return true
    }

    /**
     * Compares two 2D points with a small tolerance.
     *
     * @private
     * @param {number[]} a First projected point.
     * @param {number[]} b Second projected point.
     * @returns {boolean} `true` when the points are equal within tolerance.
     */
    static #pointsEqual2D(a, b) {
        return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9
    }

    /**
     * @private Computes the signed area of a 2D triangle.
     * @param {unknown[]} a First sequence in the calculation.
     * @param {unknown[]} b Second sequence in the calculation.
     * @param {unknown[]} c C used by the operation.
     * @returns {number} Value.
     */
    static #signedTriangleArea(a, b, c) {
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    }

    /**
     * @private Tests whether a point lies inside or on a triangle.
     * @param {unknown} point Point used for this evaluation or geometric test.
     * @param {unknown} a First operand in the calculation.
     * @param {unknown} b Second operand in the calculation.
     * @param {unknown} c C used by the operation.
     * @param {number} winding Winding used by the operation.
     * @returns {boolean} Whether the operation succeeds.
     */
    static #pointInTriangle(point, a, b, c, winding) {
        const edgeAreas = [PlanarMesher.#signedTriangleArea(a, b, point), PlanarMesher.#signedTriangleArea(b, c, point), PlanarMesher.#signedTriangleArea(c, a, point)]
        return edgeAreas.every((area) => winding * area >= -1e-9)
    }
}
