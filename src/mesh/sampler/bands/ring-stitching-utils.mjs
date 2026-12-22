import { SurfaceBandStitching } from './fallback-band-stitching.mjs'
import { TriangleRefinement } from '../triangulation/triangle-refinement.mjs'

/**
 * Utility methods for stitching sampled ring or column vertex indices.
 */
export class RingStitchingUtils {
    /**
     * Pushes locally oriented triangles between two sampled index rings.
     *
     * @param {number[]} indices Destination triangle index buffer.
     * @param {number[][]} positions Sample vertex positions.
     * @param {number[][]} normals Sample vertex normals.
     * @param {number[]} firstRingIndices Global vertex indices for the first ring or column.
     * @param {number[]} secondRingIndices Global vertex indices for the second ring or column.
     * @returns {void}
     */
    static pushTriangles(indices, positions, normals, firstRingIndices, secondRingIndices) {
        const localIndices = SurfaceBandStitching.stitchRings(firstRingIndices.length, secondRingIndices.length, false)

        for (let index = 0; index < localIndices.length; index += 3) {
            const firstIndex = this.#resolveStitchedIndex(localIndices[index], firstRingIndices, secondRingIndices)
            const secondIndex = this.#resolveStitchedIndex(localIndices[index + 1], firstRingIndices, secondRingIndices)
            const thirdIndex = this.#resolveStitchedIndex(localIndices[index + 2], firstRingIndices, secondRingIndices)
            TriangleRefinement.pushLocallyOrientedTriangle(indices, positions, normals, firstIndex, secondIndex, thirdIndex)
        }
    }

    /**
     * Resolves a local stitched-ring index into the caller's global vertex index space.
     *
     * @param {number} localIndex Local index emitted by `stitchRings`.
     * @param {number[]} firstRingIndices First-ring global vertex indices.
     * @param {number[]} secondRingIndices Second-ring global vertex indices.
     * @returns {number} Global vertex index.
     */
    static #resolveStitchedIndex(localIndex, firstRingIndices, secondRingIndices) {
        return localIndex < firstRingIndices.length
            ? firstRingIndices[localIndex]
            : secondRingIndices[localIndex - firstRingIndices.length]
    }
}
