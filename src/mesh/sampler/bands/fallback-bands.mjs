import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from './circular-rail-parameters.mjs'
import { ClosedCircleEdgeSampling } from '../geometry/closed-circles.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { TriangleRefinement } from '../triangulation/triangle-refinement.mjs'

/** Samples and aligns parameter rings and stitches adjacent rows. */
class SurfaceRings {
    /**
     * Samples a single closed ring directly on an analytic surface.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {object} circle Circle descriptor.
     * @param {number[]} startPoint Start point on the circle.
     * @param {number} segmentCount Number of subdivisions around the ring.
     * @param {number} vValue Surface v coordinate.
     * @param {boolean} [duplicateSeam=false] Whether to repeat the first point at the end of the ring.
     * @param {number} [angularDenominator] Angular denominator used by the operation.
     * @returns {number[][]} Sampled ring positions.
     * @internal
     */
    static sampleRing(
        surface,
        circle,
        startPoint,
        segmentCount,
        vValue,
        duplicateSeam = false,
        angularDenominator = segmentCount
    ) {
        const count = Math.max(3, segmentCount)
        const denominator = Math.max(Number(angularDenominator) || count, 1)
        const startAngle = AnalyticGeometry.pointAngleOnCircle(circle, startPoint)
        const points = []
        const finalSampleIndex = duplicateSeam ? count : count - 1
        for (let sampleIndex = 0; sampleIndex <= finalSampleIndex; sampleIndex += 1) {
            const ratio = sampleIndex / denominator
            const uv = [startAngle + Math.PI * 2 * ratio, vValue]
            points.push(AnalyticGeometry.evaluateSurface(surface, uv).position)
        }
        return points
    }

    /**
     * Rotates a duplicated-seam surface ring so its first point matches a reference ring U angle.
     *
     * Triangulation stitches periodic rails in surface-parameter order. STEP wires can store the
     * two closed rail edges with different seam vertices, so rotate the sampled row before stitching
     * while keeping the same boundary point set.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[][]} referenceRing Reference ring positions.
     * @param {number[][]} ring Candidate ring positions.
     * @returns {number[][]} Rotated ring positions.
     * @internal
     */
    static alignSeamedRingToReference(surface, referenceRing, ring) {
        if ((referenceRing?.length ?? 0) < 2 || (ring?.length ?? 0) < 2) {
            return ring
        }

        const hasDuplicatedSeam = CircularRailSampling.pointDistance(ring[0], ring[ring.length - 1]) < 1e-9
        const coreRing = hasDuplicatedSeam ? ring.slice(0, -1) : ring.slice()
        if (coreRing.length < 2) {
            return ring
        }

        const referenceU = AnalyticGeometry.projectToSurface(surface, referenceRing[0])[0]
        let bestIndex = 0
        let bestDelta = Infinity
        for (let pointIndex = 0; pointIndex < coreRing.length; pointIndex += 1) {
            const candidateU = AnalyticGeometry.projectToSurface(surface, coreRing[pointIndex])[0]
            const delta = Math.abs(CircularRailSampling.normalizeSweep(referenceU, candidateU))
            if (delta < bestDelta) {
                bestDelta = delta
                bestIndex = pointIndex
            }
        }

        const rotated = [...coreRing.slice(bestIndex), ...coreRing.slice(0, bestIndex)]
        if (hasDuplicatedSeam) {
            rotated.push(rotated[0].slice())
        }
        return rotated
    }
}

/** Aligns and stitches fallback surface rails and rings. */
export class SurfaceBandStitching {
    /**
     * Triangulates a strip between two equally sampled rings.
     *
     * @param {number} firstCount Vertex count of the first ring.
     * @param {number} secondCount Vertex count of the second ring.
     * @param {boolean} closed Whether the strip wraps around.
     * @param {boolean} [preferSecondRingOnTie=false] Whether equal progress should advance the second ring first.
     * @returns {number[]} Triangle indices.
     * @internal
     */
    static stitchRings(firstCount, secondCount, closed, preferSecondRingOnTie = false) {
        if (firstCount !== secondCount || firstCount < 2) {
            return SurfaceBandStitching.#stitchUnequalRings(firstCount, secondCount, closed, preferSecondRingOnTie)
        }

        const indices = []
        const segmentCount = closed ? firstCount : firstCount - 1
        for (let segmentIndex = 0; segmentIndex < segmentCount; segmentIndex += 1) {
            const firstCurrent = segmentIndex
            const firstNext = closed ? (segmentIndex + 1) % firstCount : segmentIndex + 1
            const secondCurrent = firstCount + segmentIndex
            const secondNext = firstCount + (closed ? (segmentIndex + 1) % secondCount : segmentIndex + 1)

            indices.push(firstCurrent, secondCurrent, firstNext)
            indices.push(firstNext, secondCurrent, secondNext)
        }
        return indices
    }

    /**
     * Triangulates two rings with different vertex counts using angular zippering.
     *
     * @param {number} firstCount Vertex count of the first ring.
     * @param {number} secondCount Vertex count of the second ring.
     * @param {boolean} closed Whether the strip wraps around.
     * @param {boolean} [preferSecondRingOnTie=false] Whether equal progress should advance the second ring first.
     * @returns {number[]} Triangle indices.
     * @private
     */
    static #stitchUnequalRings(firstCount, secondCount, closed, preferSecondRingOnTie = false) {
        if (firstCount < 2 || secondCount < 2) {
            return []
        }

        const indices = []
        const firstSegments = closed ? firstCount : firstCount - 1
        const secondSegments = closed ? secondCount : secondCount - 1
        let firstIndex = 0
        let secondIndex = 0

        while (firstIndex < firstSegments || secondIndex < secondSegments) {
            const firstProgress = (firstIndex + 1) / Math.max(firstSegments, 1)
            const secondProgress = (secondIndex + 1) / Math.max(secondSegments, 1)
            const advanceFirst =
                secondIndex >= secondSegments ||
                (firstIndex < firstSegments &&
                    (preferSecondRingOnTie ? firstProgress < secondProgress : firstProgress <= secondProgress))
            if (advanceFirst) {
                const firstNext = closed ? (firstIndex + 1) % firstCount : firstIndex + 1
                const secondCurrent = firstCount + (closed ? secondIndex % secondCount : secondIndex)
                indices.push(firstIndex, secondCurrent, firstNext)
                firstIndex += 1
            } else {
                const firstCurrent = closed ? firstIndex % firstCount : firstIndex
                const secondCurrent = firstCount + secondIndex
                const secondNext = firstCount + (closed ? (secondIndex + 1) % secondCount : secondIndex + 1)
                indices.push(firstCurrent, secondCurrent, secondNext)
                secondIndex += 1
            }
        }

        return indices
    }

    /**
     * Triangulates two seamed surface rows using their actual unwrapped U progress.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[][]} firstRing First ring positions.
     * @param {number[][]} secondRing Second ring positions.
     * @param {boolean} [preferSecondRingOnTie=false] Whether equal progress should advance the second ring first.
     * @returns {number[]} Triangle indices.
     * @internal
     */
    static stitchSeamedSurfaceRings(surface, firstRing, secondRing, preferSecondRingOnTie = false) {
        if ((firstRing?.length ?? 0) < 2 || (secondRing?.length ?? 0) < 2) {
            return []
        }

        const firstProgress = SurfaceBandStitching.#resolveSurfaceRingProgress(surface, firstRing)
        const secondProgress = SurfaceBandStitching.#resolveSurfaceRingProgress(surface, secondRing)
        const firstSegments = firstRing.length - 1
        const secondSegments = secondRing.length - 1
        const indices = []
        let firstIndex = 0
        let secondIndex = 0

        while (firstIndex < firstSegments || secondIndex < secondSegments) {
            const firstNextProgress = firstProgress[Math.min(firstIndex + 1, firstProgress.length - 1)]
            const secondNextProgress = secondProgress[Math.min(secondIndex + 1, secondProgress.length - 1)]
            const advanceFirst =
                firstIndex < firstSegments &&
                (preferSecondRingOnTie ? firstNextProgress < secondNextProgress : firstNextProgress <= secondNextProgress)
            if (secondIndex >= secondSegments || advanceFirst) {
                indices.push(firstIndex, firstRing.length + secondIndex, firstIndex + 1)
                firstIndex += 1
            } else {
                indices.push(firstIndex, firstRing.length + secondIndex, firstRing.length + secondIndex + 1)
                secondIndex += 1
            }
        }

        return indices
    }

    /**
     * Resolves normalized cumulative U progress for one sampled surface ring.
     *
     * @param {object} surface Analytic surface descriptor.
     * @param {number[][]} ring Ring positions.
     * @returns {number[]} Normalized progress values per ring point.
     * @private
     */
    static #resolveSurfaceRingProgress(surface, ring) {
        const progress = [0]
        let total = 0
        let previousU = AnalyticGeometry.projectToSurface(surface, ring[0])[0]
        for (let pointIndex = 1; pointIndex < ring.length; pointIndex += 1) {
            const currentU = AnalyticGeometry.projectToSurface(surface, ring[pointIndex])[0]
            total += Math.abs(normalizeSweepForProgress(previousU, currentU))
            progress.push(total)
            previousU = currentU
        }

        if (total <= 1e-12) {
            return ring.map((unusedPoint, pointIndex) => pointIndex / Math.max(ring.length - 1, 1))
        }

        return progress.map((value) => value / (Math.PI * 2))
    }
}

/**
 * Normalizes an angular span into the `[-pi, pi]` range.
 *
 * @param {number} start Start angle.
 * @param {number} end End angle.
 * @returns {number} Normalized signed sweep.
 * @private
 */
function normalizeSweepForProgress(start, end) {
    let sweep = end - start
    while (sweep <= -Math.PI) {
        sweep += Math.PI * 2
    }
    while (sweep > Math.PI) {
        sweep -= Math.PI * 2
    }
    return sweep
}

/** Samples candidate rails and closed rings for fallback bands. */
export class FallbackBandRings {
    /**
     * Samples a closed cylindrical or annular band between two circular rails.
     *
     * @param {object} face Face descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @param {object} firstCircle First analytic circle descriptor.
     * @param {object} secondCircle Second analytic circle descriptor.
     * @param {object} firstEdge First circle edge descriptor.
     * @param {object} secondEdge Second circle edge descriptor.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sampled face geometry.
     * @internal
     */
    static sampleClosedSurfaceBand(face, surface, settings, firstCircle, secondCircle, firstEdge, secondEdge) {
        const railSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const firstCount = ClosedCircleEdgeSampling.resolveEdgeSegmentCount(firstEdge, firstCircle.radius, railSettings)
        const secondCount = ClosedCircleEdgeSampling.resolveEdgeSegmentCount(secondEdge, secondCircle.radius, railSettings)
        const firstV = AnalyticGeometry.projectToSurface(surface, firstEdge.start)[1]
        const secondV = AnalyticGeometry.projectToSurface(surface, secondEdge.start)[1]
        const firstPoints = ClosedCircleEdgeSampling.sampleOrderedEdgePoints(firstCircle, firstEdge, railSettings, true)
        if (firstPoints.length === 0) {
            firstPoints.push(...SurfaceRings.sampleRing(surface, firstCircle, firstEdge.start, firstCount, firstV, true))
        }
        const sampledSecondPoints = ClosedCircleEdgeSampling.sampleOrderedEdgePoints(secondCircle, secondEdge, railSettings, true)
        if (sampledSecondPoints.length === 0) {
            sampledSecondPoints.push(...SurfaceRings.sampleRing(surface, secondCircle, secondEdge.start, secondCount, secondV, true))
        }
        const useTrailingRailSeam =
            surface?.type === 'cylinder' && face?.sameSense === false && firstEdge?.sameSense === true && secondEdge?.sameSense === false
        const useSecondRailSeam =
            surface?.type === 'cylinder' && face?.sameSense === false && firstEdge?.sameSense === false && secondEdge?.sameSense === true
        const alignedFirstPoints =
            useTrailingRailSeam || useSecondRailSeam
                ? SurfaceRings.alignSeamedRingToReference(surface, sampledSecondPoints, firstPoints)
                : firstPoints
        const secondPoints =
            useTrailingRailSeam || useSecondRailSeam
                ? sampledSecondPoints
                : SurfaceRings.alignSeamedRingToReference(surface, firstPoints, sampledSecondPoints)
        const positions = [...alignedFirstPoints, ...secondPoints]
        const normals = positions.map((point) => {
            const evaluation = AnalyticGeometry.evaluateSurface(surface, AnalyticGeometry.projectToSurface(surface, point))
            return face.sameSense ? evaluation.normal : evaluation.normal.map((value) => -value)
        })

        return {
            positions,
            normals,
            // The mesher keeps both seam columns on closed surface strips, so the zipper runs over open rows.
            indices: SurfaceBandStitching.stitchSeamedSurfaceRings(surface, alignedFirstPoints, secondPoints)
        }
    }
}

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
