import { BoundaryConstraintEdges } from './boundary-constraint-edges.mjs'
import { BsplineEvaluationTrace } from '../../../../brep/surfaces/bspline/evaluation/evaluation-trace-context.mjs'

/** Relates replay triangles to ordered vertices, orientation, and visibility. */
export class ReplayTriangleGeometry {
    /**
     * Converts one flat triangle-index buffer into index triplets.
     *
     * @param {number[]} indices Flat triangle-index buffer.
     * @returns {number[][]} Triangle triplets.
     * @internal
     */
    static toTriangleTriplets(indices) {
        const triangles = []
        for (let index = 0; index < indices.length; index += 3) {
            triangles.push([indices[index], indices[index + 1], indices[index + 2]])
        }
        return triangles
    }

    /**
     * Bounds the U and V coordinates of a point list in one pass.
     *
     * Each bound equals `Math.min(...points.map((point) => point[0]))` and its three siblings: Math.min and
     * Math.max are order-independent, return NaN once any coordinate is NaN, and order -0 below +0, so
     * folding the coordinates one by one gives the same values without four coordinate arrays and spreads.
     * A hole in `points` contributes undefined (NaN), as a hole in the mapped list did when spread.
     * @param {number[][]} points Points whose first two coordinates are bounded; a stored non-array element throws as before.
     * @returns {number[]} `[uMin, uMax, vMin, vMax]`; Infinity and -Infinity for an empty list.
     * @internal
     */
    static coordinateBounds(points) {
        let uMin = Infinity
        let uMax = -Infinity
        let vMin = Infinity
        let vMax = -Infinity
        for (let index = 0; index < points.length; index += 1) {
            const point = points[index]
            const hole = point === undefined && !(index in points)
            const u = hole ? undefined : point[0]
            const v = hole ? undefined : point[1]
            uMin = Math.min(uMin, u)
            uMax = Math.max(uMax, u)
            vMin = Math.min(vMin, v)
            vMax = Math.max(vMax, v)
        }
        return [uMin, uMax, vMin, vMax]
    }

    /**
     * Builds one ordered sequential triangle-id list.
     *
     * The geometry kernel element ids start at `1`, and every new triangle appended through triangle insertion
     * receives the next positive id. Replaying that convention in the JS order payload keeps later
     * packed-map traversal aligned with the domain walk.
     *
     * @param {number} triangleCount Number of live triangles.
     * @returns {number[]} One-based triangle order ids.
     * @internal
     */
    static buildSequentialTriangleOrderIds(triangleCount) {
        return Array.from(
            {
                length: triangleCount
            },
            (unusedValue, index) => index + 1
        )
    }

    /**
     * Reports whether replay instrumentation should log one UV point.
     *
     * @param {number[]|null|undefined} point UV point to inspect.
     * @returns {boolean} `true` when the current node process requests tracing for the point.
     * @internal
     */
    static shouldDebugPoint(point) {
        if (!Array.isArray(point) || point.length < 2) {
            return false
        }

        const debugPoint = BsplineEvaluationTrace.resolveTraceFlags().replayPoint
        return debugPoint.length > 0 && debugPoint === point.map((value) => Number(value.toFixed(6))).join(',')
    }

    /**
     * Formats one replay UV point for compact debug logging.
     *
     * @param {number[]|null|undefined} point UV point to format.
     * @returns {string} Stable rounded UV key.
     * @internal
     */
    static formatDebugPoint(point) {
        return Array.isArray(point) ? point.map((value) => Number(value.toFixed(6))).join(',') : 'n/a'
    }

    /**
     * Builds one adjacency map from shared edges to incident triangle slots.
     *
     * @param {number[][]} triangles Triangle index triplets.
     * @returns {Map<string, {triangleIndex: number, edgeIndex: number}[]>} Shared-edge adjacency.
     * @internal
     */
    static buildTriangleEdgeAdjacency(triangles) {
        const adjacency = new Map()
        for (let triangleIndex = 0; triangleIndex < triangles.length; triangleIndex += 1) {
            const triangle = triangles[triangleIndex]
            for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
                const firstIndex = triangle[edgeIndex]
                const secondIndex = triangle[(edgeIndex + 1) % 3]
                const key = BoundaryConstraintEdges.edgeKey(firstIndex, secondIndex)
                const entries = adjacency.get(key)
                if (entries) {
                    entries.push({
                        triangleIndex,
                        edgeIndex
                    })
                } else {
                    adjacency.set(key, [
                        {
                            triangleIndex,
                            edgeIndex
                        }
                    ])
                }
            }
        }
        return adjacency
    }

    /**
     * Resolves the triangle-local vertex opposite to one shared edge.
     *
     * @param {number[]} triangle Triangle index triplet.
     * @param {number} firstSharedIndex First shared vertex index.
     * @param {number} secondSharedIndex Second shared vertex index.
     * @returns {number} Opposite vertex index.
     * @internal
     */
    static resolveOppositeTriangleVertex(triangle, firstSharedIndex, secondSharedIndex) {
        if (triangle[0] !== firstSharedIndex && triangle[0] !== secondSharedIndex) {
            return triangle[0]
        }
        if (triangle[1] !== firstSharedIndex && triangle[1] !== secondSharedIndex) {
            return triangle[1]
        }
        if (triangle[2] !== firstSharedIndex && triangle[2] !== secondSharedIndex) {
            return triangle[2]
        }
        return undefined
    }
}
