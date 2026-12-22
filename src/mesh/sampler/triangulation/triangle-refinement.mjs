import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'

/** Refines surface triangles and keeps their orientation, normals, and UV bookkeeping consistent. */
export class TriangleRefinement {
    /**
     * Computes refine trimmed surface triangles for triangle refinement.
     * @param {object} surface Support surface descriptor for this operation.
     * @param {unknown} sameSense Same sense used by the operation.
     * @param {{ position: number[], uv: number[] }[]} loopSamples Loop samples used by the operation.
     * @param {number[][]} loopUvs Loop uvs used by the operation.
     * @param {number[]} baseIndices Base indices used by the operation.
     * @param {object} settings Meshing settings for the current face or occurrence with `trimmedSurfaceRefinementMaxDepth`.
     * @returns {{ positions: unknown[], normals: unknown[], indices: unknown[] }} Value.
     */
    static refineTrimmedSurfaceTriangles(surface, sameSense, loopSamples, loopUvs, baseIndices, settings) {
        const positions = []
        const normals = []
        const indices = []
        const vertexUvs = []
        const vertexIndexByKey = new Map()
        const boundaryVertexIndices = []
        const maxDepth =
            settings?.trimmedSurfaceRefinementMaxDepth ??
            (surface?.type === 'torus' ? 2 : surface?.type === 'bspline_surface' ? 2 : surface?.type === 'sphere' ? 1 : 0)

        /**
         * Resolves a stable vertex index for one UV sample, reusing midpoint vertices shared by adjacent triangles.
         *
         * @param {number[]} uv Surface parameters.
         * @param {number[]|null} [preferredPosition=null] Optional exact boundary position.
         * @returns {number} Vertex index.
         */
        function resolveVertexIndex(uv, preferredPosition = null) {
            const key = TriangleRefinement.trimmedUvKey(uv)
            if (vertexIndexByKey.has(key)) {
                return vertexIndexByKey.get(key)
            }

            const evaluation = AnalyticGeometry.evaluateSurface(surface, uv)
            const index = positions.length
            positions.push(preferredPosition ?? evaluation.position)
            normals.push(sameSense ? evaluation.normal : evaluation.normal.map((value) => -value))
            vertexUvs.push(uv.slice())
            vertexIndexByKey.set(key, index)
            return index
        }

        /**
         * Recursively refines one UV triangle when its curved-surface deflection exceeds the target tolerance.
         *
         * @param {number} firstIndex First vertex index.
         * @param {number} secondIndex Second vertex index.
         * @param {number} thirdIndex Third vertex index.
         * @param {number} depth Current refinement depth.
         * @returns {void}
         */
        function appendTriangle(firstIndex, secondIndex, thirdIndex, depth) {
            if (
                depth < maxDepth &&
                TriangleRefinement.#triangleNeedsRefinement(
                    surface,
                    vertexUvs[firstIndex],
                    vertexUvs[secondIndex],
                    vertexUvs[thirdIndex],
                    positions[firstIndex],
                    positions[secondIndex],
                    positions[thirdIndex],
                    settings
                )
            ) {
                const firstSecondIndex = resolveVertexIndex(TriangleRefinement.midpointUv(vertexUvs[firstIndex], vertexUvs[secondIndex]))
                const secondThirdIndex = resolveVertexIndex(TriangleRefinement.midpointUv(vertexUvs[secondIndex], vertexUvs[thirdIndex]))
                const thirdFirstIndex = resolveVertexIndex(TriangleRefinement.midpointUv(vertexUvs[thirdIndex], vertexUvs[firstIndex]))

                appendTriangle(firstIndex, firstSecondIndex, thirdFirstIndex, depth + 1)
                appendTriangle(firstSecondIndex, secondIndex, secondThirdIndex, depth + 1)
                appendTriangle(thirdFirstIndex, secondThirdIndex, thirdIndex, depth + 1)
                appendTriangle(firstSecondIndex, secondThirdIndex, thirdFirstIndex, depth + 1)
                return
            }

            TriangleRefinement.pushLocallyOrientedTriangle(indices, positions, normals, firstIndex, secondIndex, thirdIndex)
        }

        for (let sampleIndex = 0; sampleIndex < loopSamples.length; sampleIndex += 1) {
            boundaryVertexIndices.push(resolveVertexIndex(loopUvs[sampleIndex], loopSamples[sampleIndex].position))
        }

        for (let index = 0; index < baseIndices.length; index += 3) {
            appendTriangle(
                boundaryVertexIndices[baseIndices[index]],
                boundaryVertexIndices[baseIndices[index + 1]],
                boundaryVertexIndices[baseIndices[index + 2]],
                0
            )
        }

        return {
            positions,
            normals,
            indices
        }
    }

    /**
     * Reports whether one curved-surface triangle exceeds the requested deflection tolerance.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[]} firstUv First surface parameter.
     * @param {number[]} secondUv Second surface parameter.
     * @param {number[]} thirdUv Third surface parameter.
     * @param {number[]} firstPosition First sampled position.
     * @param {number[]} secondPosition Second sampled position.
     * @param {number[]} thirdPosition Third sampled position.
     * @param {{linearDeflection: number}} settings Meshing settings.
     * @returns {boolean} `true` when the triangle should be split.
     * @private
     */
    static #triangleNeedsRefinement(surface, firstUv, secondUv, thirdUv, firstPosition, secondPosition, thirdPosition, settings) {
        const tolerance = Math.max((Number(settings?.linearDeflection) || 0) * (settings?.trimmedSurfaceRefinementLinearMultiplier ?? 1), 1e-6)
        const probes = [
            {
                uv: TriangleRefinement.midpointUv(firstUv, secondUv),
                linearPosition: TriangleRefinement.midpoint3(firstPosition, secondPosition)
            },
            {
                uv: TriangleRefinement.midpointUv(secondUv, thirdUv),
                linearPosition: TriangleRefinement.midpoint3(secondPosition, thirdPosition)
            },
            {
                uv: TriangleRefinement.midpointUv(thirdUv, firstUv),
                linearPosition: TriangleRefinement.midpoint3(thirdPosition, firstPosition)
            },
            {
                uv: TriangleRefinement.averageUv3(firstUv, secondUv, thirdUv),
                linearPosition: TriangleRefinement.#averagePoint3(firstPosition, secondPosition, thirdPosition)
            }
        ]

        for (const probe of probes) {
            const surfacePosition = AnalyticGeometry.evaluateSurface(surface, probe.uv).position
            if (CircularRailSampling.pointDistance(surfacePosition, probe.linearPosition) > tolerance) {
                return true
            }
        }

        return false
    }

    /**
     * Emits one triangle with winding aligned to its sampled vertex normals.
     *
     * Whole-face winding correction later in the pipeline cannot fix mixed-sign triangles inside one
     * trimmed periodic patch, so the trimmed-surface path orients each triangle before export.
     *
     * @param {number[]} indices Output index array.
     * @param {number[][]} positions Vertex positions.
     * @param {number[][]} normals Vertex normals.
     * @param {number} firstIndex First vertex index.
     * @param {number} secondIndex Second vertex index.
     * @param {number} thirdIndex Third vertex index.
     * @internal
     * @returns {void}
     */
    static pushLocallyOrientedTriangle(indices, positions, normals, firstIndex, secondIndex, thirdIndex) {
        const first = positions[firstIndex]
        const second = positions[secondIndex]
        const third = positions[thirdIndex]
        const firstNormal = normals[firstIndex]
        const secondNormal = normals[secondIndex]
        const thirdNormal = normals[thirdIndex]
        const edgeA = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
        const edgeB = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
        const cross = [
            edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1],
            edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2],
            edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]
        ]
        const averagedNormal = [
            firstNormal[0] + secondNormal[0] + thirdNormal[0],
            firstNormal[1] + secondNormal[1] + thirdNormal[1],
            firstNormal[2] + secondNormal[2] + thirdNormal[2]
        ]
        const dot = cross[0] * averagedNormal[0] + cross[1] * averagedNormal[1] + cross[2] * averagedNormal[2]

        if (dot < 0) {
            indices.push(firstIndex, thirdIndex, secondIndex)
            return
        }

        indices.push(firstIndex, secondIndex, thirdIndex)
    }

    /**
     * Reorients every triangle in one strip mesh against its sampled normals.
     *
     * @param {number[]} baseIndices Triangle indices.
     * @param {number[][]} positions Vertex positions.
     * @param {number[][]} normals Vertex normals.
     * @returns {number[]} Winding-corrected triangle indices.
     * @internal
     */
    static orientStripTrianglesLocally(baseIndices, positions, normals) {
        const oriented = []
        for (let index = 0; index < baseIndices.length; index += 3) {
            TriangleRefinement.pushLocallyOrientedTriangle(oriented, positions, normals, baseIndices[index], baseIndices[index + 1], baseIndices[index + 2])
        }
        return oriented
    }

    /**
     * Computes vertex normals using the vertex normal calculation accumulation model.
     *
     * Normal calculation computes one single-precision triangle cross product per face triangle, accumulates that
     * vector into each referenced node, and normalizes the accumulated node vectors. The importer then
     * optionally flips those normals for reversed faces.
     *
     * @param {number[][]} positions Vertex positions.
     * @param {number[]} indices Triangle index buffer.
     * @param {boolean} sameSense Face orientation flag to apply after accumulation.
     * @returns {number[][]} Vertex normals.
     */
    static computePolyTriangulationVertexNormals(positions, indices, sameSense) {
        const normals = positions.map(() => [0, 0, 0])
        for (let index = 0; index < indices.length; index += 3) {
            const firstIndex = indices[index]
            const secondIndex = indices[index + 1]
            const thirdIndex = indices[index + 2]
            const first = positions[firstIndex]
            const second = positions[secondIndex]
            const third = positions[thirdIndex]
            const edgeA = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
            const edgeB = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
            const triangleNormal = [
                Math.fround(edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1]),
                Math.fround(edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2]),
                Math.fround(edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0])
            ]
            for (const vertexIndex of [firstIndex, secondIndex, thirdIndex]) {
                normals[vertexIndex][0] = Math.fround(normals[vertexIndex][0] + triangleNormal[0])
                normals[vertexIndex][1] = Math.fround(normals[vertexIndex][1] + triangleNormal[1])
                normals[vertexIndex][2] = Math.fround(normals[vertexIndex][2] + triangleNormal[2])
            }
        }

        const orientation = sameSense ? 1 : -1
        return normals.map((normal) => {
            const length = Math.hypot(normal[0], normal[1], normal[2])
            if (length === 0) {
                return [0, 0, orientation]
            }

            return [
                Math.fround((normal[0] / length) * orientation),
                Math.fround((normal[1] / length) * orientation),
                Math.fround((normal[2] / length) * orientation)
            ]
        })
    }

    /**
     * Computes the midpoint of two UV coordinates.
     *
     * @param {number[]} firstUv First parameter coordinate.
     * @param {number[]} secondUv Second parameter coordinate.
     * @returns {number[]} Midpoint UV coordinate.
     * @internal
     */
    static midpointUv(firstUv, secondUv) {
        return [(firstUv[0] + secondUv[0]) / 2, (firstUv[1] + secondUv[1]) / 2]
    }

    /**
     * Computes the centroid of one UV triangle.
     *
     * @param {number[]} firstUv First parameter coordinate.
     * @param {number[]} secondUv Second parameter coordinate.
     * @param {number[]} thirdUv Third parameter coordinate.
     * @returns {number[]} Average UV coordinate.
     * @internal
     */
    static averageUv3(firstUv, secondUv, thirdUv) {
        return [(firstUv[0] + secondUv[0] + thirdUv[0]) / 3, (firstUv[1] + secondUv[1] + thirdUv[1]) / 3]
    }

    /**
     * Computes the midpoint of two 3D positions.
     *
     * @param {number[]} first First position.
     * @param {number[]} second Second position.
     * @returns {number[]} Midpoint position.
     * @internal
     */
    static midpoint3(first, second) {
        return [(first[0] + second[0]) / 2, (first[1] + second[1]) / 2, (first[2] + second[2]) / 2]
    }

    /**
     * Computes the centroid of one 3D triangle.
     *
     * @param {number[]} first First position.
     * @param {number[]} second Second position.
     * @param {number[]} third Third position.
     * @returns {number[]} Average position.
     * @private
     */
    static #averagePoint3(first, second, third) {
        return [(first[0] + second[0] + third[0]) / 3, (first[1] + second[1] + third[1]) / 3, (first[2] + second[2] + third[2]) / 3]
    }

    /**
     * Builds a stable lookup key for one UV coordinate.
     *
     * @param {number[]} uv Surface parameters.
     * @returns {string} Rounded UV key.
     * @internal
     */
    static trimmedUvKey(uv) {
        return `${Number(uv[0]).toFixed(12)},${Number(uv[1]).toFixed(12)}`
    }
}
