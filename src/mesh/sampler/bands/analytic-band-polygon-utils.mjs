import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { Vector3 } from '../../../brep/placement/vector3-utils.mjs'

/** Builds and indexes trimmed polygons on analytic surface bands. */
export class AnalyticBandPolygon {
    /**
     * Evaluates a UV triangulation on an analytic surface while preserving exact boundary points.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{position: number[], uv: number[]}[]} boundaryLoop Boundary samples aligned with the triangulation prefix.
     * @param {{positions: number[][], indices: number[], nodeEvaluationUvs?: number[][]}} triangulation UV mesh with registration-time evaluation UVs.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry.
     * @internal
     */
    static buildAnalyticSurfacePolygonSample(face, surface, boundaryLoop, triangulation) {
        const positions = []
        const normals = []

        for (let index = 0; index < triangulation.positions.length; index += 1) {
            // Delaunay vertex insertion records XYZ before UV is normalized into the range metric.
            // Re-evaluating the decoded mesh UV can move a registered point by one ULP.
            const uv = triangulation.nodeEvaluationUvs?.[index] ?? triangulation.positions[index]
            const evaluation = AnalyticGeometry.evaluateSurface(surface, uv)
            positions.push(boundaryLoop[index]?.position ?? evaluation.position)
            normals.push(face.sameSense ? evaluation.normal : evaluation.normal.map((value) => -value))
        }

        return {
            positions,
            normals,
            indices: AnalyticBandPolygon.#orientAnalyticSurfacePolygonTriangles(positions, normals, triangulation.indices)
        }
    }

    /**
     * Orients analytic polygon triangles against the same face-side normals exported per vertex.
     *
     * Range replay retains the classifier's triangle graph but serializes each triangle on the
     * oriented face side. Replay boundary order can be opposite to that face side on periodic surfaces,
     * so align winding without changing any diagonal or vertex ordering.
     *
     * @param {number[][]} positions Evaluated mesh positions.
     * @param {number[][]} normals Oriented vertex normals.
     * @param {number[]} indices Source triangle indices.
     * @returns {number[]} Triangle indices oriented to the analytic face side.
     * @private
     */
    static #orientAnalyticSurfacePolygonTriangles(positions, normals, indices) {
        const orientedIndices = []
        for (let index = 0; index < indices.length; index += 3) {
            const triangle = indices.slice(index, index + 3)
            const first = positions[triangle[0]]
            const second = positions[triangle[1]]
            const third = positions[triangle[2]]
            const firstEdge = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
            const secondEdge = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
            const triangleNormal = [
                firstEdge[1] * secondEdge[2] - firstEdge[2] * secondEdge[1],
                firstEdge[2] * secondEdge[0] - firstEdge[0] * secondEdge[2],
                firstEdge[0] * secondEdge[1] - firstEdge[1] * secondEdge[0]
            ]
            const targetNormal = triangle.reduce(
                (sum, vertexIndex) => [sum[0] + normals[vertexIndex][0], sum[1] + normals[vertexIndex][1], sum[2] + normals[vertexIndex][2]],
                [0, 0, 0]
            )
            orientedIndices.push(...(Vector3.dot(triangleNormal, targetNormal) < 0 ? [triangle[0], triangle[2], triangle[1]] : triangle))
        }
        return orientedIndices
    }
}
