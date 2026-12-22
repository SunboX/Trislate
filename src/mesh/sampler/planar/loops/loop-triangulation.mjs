import { PlanarMesher } from '../../planar-mesher.mjs'
// Loading this dependency preserves initialization of the B-spline pcurve samplers.
import '../../ruled-surfaces/boundaries/wire-loop-sampling.mjs'
import { PlanarGeometry } from '../geometry-utils.mjs'

/** Triangulates planar boundary loops with retained pcurve constraints. */
export class PlanarLoopTriangulation {
    /**
     * Triangulates one planar outer loop plus one or more inner loops by bridging holes before ear clipping.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Outer loop with counter-clockwise winding.
     * @param {Array<{position: number[], uv: number[]}[]>} innerLoops Inner loops with clockwise winding.
     * @param {{preserveNearEdgeIntersections?: boolean}} [options] Hole-bridge emission options.
     * @returns {{positions: number[][], indices: number[]}} Deduplicated planar vertices and triangle indices.
     * @internal
     */
    static triangulateFaceLoops(outerLoop, innerLoops, options = {}) {
        const mergedLoopResult = PlanarLoopTriangulation.#mergeLoopsPreservingTouchingHoles(outerLoop, innerLoops, {
            preserveNearEdgeIntersections: options.preserveNearEdgeIntersections ?? false
        })
        const mergedLoop = mergedLoopResult.loop
        if (mergedLoop.length < 3) {
            return PlanarGeometry.createEmptySample()
        }

        const triangulation = PlanarMesher.triangulate(mergedLoop.map((sample) => [sample.uv[0], sample.uv[1], 0])).indices
        if (triangulation.length === 0) {
            return PlanarGeometry.createEmptySample()
        }

        const positions = []
        const vertexLookup = new Map()

        /**
         * Resolves a stable vertex index for one bridged planar-loop sample.
         *
         * @param {{position: number[], uv: number[]}} sample Bridged loop sample.
         * @returns {number} Deduplicated vertex index.
         */
        function resolveVertexIndex(sample) {
            const outputSample = PlanarGeometry.resolveBridgeOutputSample(sample)
            const key = `${PlanarGeometry.roundedCoordinate(outputSample.uv[0])},${PlanarGeometry.roundedCoordinate(outputSample.uv[1])}`
            if (vertexLookup.has(key)) {
                return vertexLookup.get(key)
            }

            const index = positions.length
            positions.push(outputSample.position)
            vertexLookup.set(key, index)
            return index
        }

        const mergedIndices = mergedLoop.map((sample) => resolveVertexIndex(sample))
        const indices = []
        for (let index = 0; index < triangulation.length; index += 3) {
            const first = mergedIndices[triangulation[index]]
            const second = mergedIndices[triangulation[index + 1]]
            const third = mergedIndices[triangulation[index + 2]]
            if (first === second || second === third || third === first) {
                continue
            }
            indices.push(first, second, third)
        }

        return {
            positions,
            indices,
            touchingLoopCount: mergedLoopResult.touchingLoopCount
        }
    }

    /**
     * Merges touching inner loops as boundary pinches before falling back to bridge insertion.
     *
     * Classifier wires may keep a circular hole tangent point both on the inner wire and on the
     * outer line. That domain is topologically a pinched boundary, not a separated hole that needs an
     * artificial bridge. Splicing loops with exactly one shared UV keeps the tangent vertex and
     * lets the existing output deduplication export a single mesh node at the shared point.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Outer boundary loop.
     * @param {Array<{position: number[], uv: number[]}[]>} innerLoops Inner void loops.
     * @param {{preserveNearEdgeIntersections?: boolean}} options Hole-bridge emission options.
     * @returns {{loop: {position: number[], uv: number[]}[], touchingLoopCount: number}} Merged loop and touching-loop count.
     * @private
     */
    static #mergeLoopsPreservingTouchingHoles(outerLoop, innerLoops, options) {
        let mergedLoop = outerLoop.slice()
        const separatedLoops = []
        let touchingLoopCount = 0

        for (const innerLoop of innerLoops) {
            const sharedVertex = PlanarLoopTriangulation.#findSingleSharedLoopVertex(mergedLoop, innerLoop)
            if (!sharedVertex) {
                separatedLoops.push(innerLoop)
                continue
            }

            mergedLoop = PlanarLoopTriangulation.#spliceTouchingLoop(mergedLoop, innerLoop, sharedVertex)
            touchingLoopCount += 1
        }

        if (separatedLoops.length === 0) {
            return {
                loop: mergedLoop,
                touchingLoopCount
            }
        }

        const bridgedLoop = PlanarGeometry.mergeLoops(mergedLoop, separatedLoops, options)
        return {
            loop: bridgedLoop,
            touchingLoopCount
        }
    }

    /**
     * Finds a single shared UV vertex between two planar loops.
     *
     * @param {{uv: number[]}[]} outerLoop Current outer/merged loop.
     * @param {{uv: number[]}[]} innerLoop Candidate touching loop.
     * @returns {{outerIndex: number, innerIndex: number}|null} Shared vertex indexes, or `null` when not uniquely shared.
     * @private
     */
    static #findSingleSharedLoopVertex(outerLoop, innerLoop) {
        const outerEntriesByKey = new Map()
        for (let index = 0; index < outerLoop.length; index += 1) {
            const key = PlanarLoopTriangulation.#uvKey(outerLoop[index].uv)
            const entries = outerEntriesByKey.get(key) ?? []
            entries.push(index)
            outerEntriesByKey.set(key, entries)
        }

        const matches = []
        for (let index = 0; index < innerLoop.length; index += 1) {
            const outerEntries = outerEntriesByKey.get(PlanarLoopTriangulation.#uvKey(innerLoop[index].uv)) ?? []
            for (const outerIndex of outerEntries) {
                matches.push({
                    outerIndex,
                    innerIndex: index
                })
            }
        }

        return matches.length === 1 ? matches[0] : null
    }

    /**
     * Splices one inner loop into the outer loop at a shared tangent vertex.
     *
     * @param {{position: number[], uv: number[]}[]} outerLoop Current outer/merged loop.
     * @param {{position: number[], uv: number[]}[]} innerLoop Touching inner loop.
     * @param {{outerIndex: number, innerIndex: number}} sharedVertex Shared vertex indexes.
     * @returns {{position: number[], uv: number[]}[]} Pinched single-loop boundary.
     * @private
     */
    static #spliceTouchingLoop(outerLoop, innerLoop, sharedVertex) {
        const rotatedInnerLoop = [...innerLoop.slice(sharedVertex.innerIndex), ...innerLoop.slice(0, sharedVertex.innerIndex)]
        const sharedLoopEnd = {
            ...rotatedInnerLoop[0],
            position: rotatedInnerLoop[0].position.slice(),
            uv: rotatedInnerLoop[0].uv.slice()
        }

        return [
            ...outerLoop.slice(0, sharedVertex.outerIndex + 1),
            ...rotatedInnerLoop.slice(1),
            sharedLoopEnd,
            ...outerLoop.slice(sharedVertex.outerIndex + 1)
        ]
    }

    /**
     * Builds a rounded UV key for planar topology matching.
     *
     * @param {number[]} uv UV coordinate.
     * @returns {string} Stable UV key.
     * @private
     */
    static #uvKey(uv) {
        return `${PlanarGeometry.roundedCoordinate(uv[0])},${PlanarGeometry.roundedCoordinate(uv[1])}`
    }
}
