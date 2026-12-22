import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { AffineTransform } from '../../../brep/placement/transforms.mjs'
import { StructuredBsplinePolygon } from '../bspline/polygons/sample.mjs'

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
     * Triangulates a boundary-only cylinder classifier in the range-splitter basis.
     *
     * The mesher scales the periodic U coordinate by the angular step over the sampled placed V length
     * before Watson insertion. This metric applies to arbitrary cylinder boundary polygons, not only
     * pairs of closed circular rails, and determines the retained diagonals for non-planar composite
     * B-spline boundaries.
     *
     * @param {object} surface Analytic cylinder descriptor.
     * @param {number[][]} boundaryUvs Ordered, continuously unwrapped boundary UVs.
     * @param {{angularStep?: number, supportTransform?: number[][], applyReplayFrontierAdjust?: boolean}} [options={}] Cylinder triangulation options.
     * @returns {number[]} Triangle indices in boundary-loop order.
     */
    static triangulateCylinderBoundaryLoop(surface, boundaryUvs, options = {}) {
        if (surface?.type !== 'cylinder' || (boundaryUvs?.length ?? 0) < 3) {
            return []
        }

        const rangeBasisMetrics = SurfaceBandStitching.#resolveCylinderRangeBasisMetrics(boundaryUvs, surface, options?.supportTransform)
        const basisAngularStep = options?.angularStep
        const basisBoundaryUvs = SurfaceBandStitching.#buildCylinderRangeBasisBoundaryUvs(boundaryUvs, basisAngularStep, rangeBasisMetrics)
        const triangulation = StructuredBsplinePolygon.triangulateConstrainedDelaunayPolygon(basisBoundaryUvs, [], {
            boundaryInsertionOrder: 'sum',
            constraintMode: 'replay',
            retainReplayState: false,
            applyReplayFrontierAdjust: options?.applyReplayFrontierAdjust === true,
            circleCellCounts: SurfaceBandStitching.#resolveCylinderCircleCellCounts(boundaryUvs.length, basisAngularStep, rangeBasisMetrics)
        })
        return triangulation.indices
    }

    /**
     * Applies surface length estimation along V for cylinders.
     *
     * @param {object} surface Analytic cylinder descriptor.
     * @param {number} uMin Minimum U range.
     * @param {number} uMax Maximum U range.
     * @param {number} vMin Minimum V range.
     * @param {number} vMax Maximum V range.
     * @param {number[][]|undefined} supportTransform Face-location transform.
     * @returns {number} Sampled V length.
     */
    static computeCylinderRangeLengthV(surface, uMin, uMax, vMin, vMax, supportTransform) {
        const dv = 0.05 * (vMax - vMin)
        const uMid = 0.5 * (uMin + uMax)
        let firstPoint = SurfaceBandStitching.#evaluateCylinderRangePoint(surface, uMin, vMin, supportTransform)
        let middlePoint = SurfaceBandStitching.#evaluateCylinderRangePoint(surface, uMid, vMin, supportTransform)
        let lastPoint = SurfaceBandStitching.#evaluateCylinderRangePoint(surface, uMax, vMin, supportTransform)
        let length = 0

        for (let sampleIndex = 1, vCurrent = vMin + dv; sampleIndex <= 20; sampleIndex += 1, vCurrent += dv) {
            const nextFirstPoint = SurfaceBandStitching.#evaluateCylinderRangePoint(surface, uMin, vCurrent, supportTransform)
            const nextMiddlePoint = SurfaceBandStitching.#evaluateCylinderRangePoint(surface, uMid, vCurrent, supportTransform)
            const nextLastPoint = SurfaceBandStitching.#evaluateCylinderRangePoint(surface, uMax, vCurrent, supportTransform)
            length +=
                SurfaceBandStitching.#distance3d(firstPoint, nextFirstPoint) +
                SurfaceBandStitching.#distance3d(middlePoint, nextMiddlePoint) +
                SurfaceBandStitching.#distance3d(lastPoint, nextLastPoint)
            firstPoint = nextFirstPoint
            middlePoint = nextMiddlePoint
            lastPoint = nextLastPoint
        }

        return length / 3
    }

    /**
     * Scales seam-expanded cylinder UVs into the cylinder range-splitter basis.
     *
     * Delaunay stores nodes in the range splitter coordinate system. For cylinders, the U step is
     * the angular arc step divided by the V span, while V remains unscaled. The raw UVs are only restored
     * when the mesher exports the triangles, so this stitching path can run directly in that basis.
     *
     * @param {number[][]} boundaryUvs Seam-expanded cylinder UVs.
     * @param {number|undefined} angularStep Angular arc step for the cylinder radius and meshing settings.
     * @param {{uMin: number, uMax: number, vMin: number, vMax: number, vRange: number, lengthV: number}} metrics Range-basis metrics.
     * @returns {number[][]} Boundary UVs in cylinder range-splitter coordinates.
     * @private
     */
    static #buildCylinderRangeBasisBoundaryUvs(boundaryUvs, angularStep, metrics) {
        if ((boundaryUvs?.length ?? 0) < 3) {
            return boundaryUvs ?? []
        }

        const deltaU =
            Math.max(Number(angularStep) || 0, 0) / Math.max(Number(metrics?.lengthV) || 0, Number(metrics?.vRange) || 0, 1e-12)
        if (!Number.isFinite(deltaU) || deltaU <= 1e-12) {
            return boundaryUvs
        }

        return boundaryUvs.map((uv) => [(uv[0] - metrics.uMin) / deltaU, uv[1] - metrics.vMin])
    }

    /**
     * Resolves cylinder range-splitter metrics for boundary-only Delaunay replay.
     *
     * Sampling V at the minimum, midpoint and maximum U gives `max(lengthV, rangeV)` as the cylinder
     * U-scale denominator. Replaying that arithmetic keeps Delaunay co-circular ties on the same side
     * of the range basis.
     *
     * @param {number[][]} boundaryUvs Seam-expanded cylinder UVs.
     * @param {object} surface Analytic cylinder descriptor.
     * @param {number[][]|undefined} supportTransform Face-location transform.
     * @returns {{uMin: number, uMax: number, vMin: number, vMax: number, vRange: number, lengthV: number}} Range-basis metrics.
     * @private
     */
    static #resolveCylinderRangeBasisMetrics(boundaryUvs, surface, supportTransform) {
        const uValues = boundaryUvs.map((uv) => uv[0])
        const vValues = boundaryUvs.map((uv) => uv[1])
        const uMin = Math.min(...uValues)
        const uMax = Math.max(...uValues)
        const vMin = Math.min(...vValues)
        const vMax = Math.max(...vValues)
        const vRange = vMax - vMin
        const lengthV =
            surface?.type === 'cylinder' && Number.isFinite(vRange) && vRange > 0
                ? SurfaceBandStitching.computeCylinderRangeLengthV(surface, uMin, uMax, vMin, vMax, supportTransform)
                : vRange

        return {
            uMin,
            uMax,
            vMin,
            vMax,
            vRange,
            lengthV: Number.isFinite(lengthV) && lengthV > 0 ? lengthV : vRange
        }
    }

    /**
     * Evaluates the cylinder through the placed face surface used by point evaluation range sampling.
     *
     * @param {object} surface Analytic cylinder descriptor.
     * @param {number} u U parameter.
     * @param {number} v V parameter.
     * @param {number[][]|undefined} supportTransform Face-location transform.
     * @returns {number[]} Placed surface point.
     * @private
     */
    static #evaluateCylinderRangePoint(surface, u, v, supportTransform) {
        const point = AnalyticGeometry.evaluateSurface(surface, [u, v]).position
        return SurfaceBandStitching.#isAffineTransformMatrix(supportTransform) ? AffineTransform.point(point, supportTransform) : point
    }

    /**
     * Reports whether a value is a usable row-major affine transform.
     *
     * @param {unknown} matrix Candidate matrix.
     * @returns {boolean} `true` for a 4x4 numeric matrix.
     * @private
     */
    static #isAffineTransformMatrix(matrix) {
        return Array.isArray(matrix) && matrix.length === 4 && matrix.every((row) => Array.isArray(row) && row.length === 4 && row.every(Number.isFinite))
    }

    /**
     * Computes 3D Euclidean distance.
     *
     * @param {number[]} first First 3D point.
     * @param {number[]} second Second 3D point.
     * @returns {number} Distance between points.
     * @private
     */
    static #distance3d(first, second) {
        const dx = first[0] - second[0]
        const dy = first[1] - second[1]
        const dz = first[2] - second[2]
        return Math.sqrt(dx * dx + dy * dy + dz * dz)
    }

    /**
     * Applies grid cell count for cylinder boundary-only Delaunay replay.
     *
     * Cylinder range splitting sets `deltaU` from the angular arc step over the sampled V length,
     * then divides the U bucket input by the V range. Cell count adjustment drives the V-cell count from
     * the initial vertex count for cylinder surfaces.
     *
     * @param {number} boundaryVertexCount Number of boundary nodes inserted into the structure.
     * @param {number|undefined} angularStep Angular arc step for this cylinder.
     * @param {{vRange: number, lengthV: number}} metrics Range-basis metrics.
     * @returns {number[]|null} Circle cell counts `[u, v]`, or `null` when the inputs are unusable.
     * @private
     */
    static #resolveCylinderCircleCellCounts(boundaryVertexCount, angularStep, metrics) {
        const period = Math.PI * 2
        const vRange = Math.max(Number(metrics?.vRange) || 0, 1e-12)
        const lengthV = Math.max(Number(metrics?.lengthV) || 0, vRange)
        const uSegments = (period * lengthV) / (Math.max(Number(angularStep) || 0, 1e-12) * vRange)
        const vertexCount = Math.max(Number(boundaryVertexCount) || 0, 2)
        if (!Number.isFinite(uSegments) || uSegments <= 0) {
            return null
        }

        return [Math.max(SurfaceBandStitching.#cellCountFromLength(uSegments), 2), Math.max(SurfaceBandStitching.#cellCountFromLength(vertexCount), 2)]
    }

    /**
     * Computes the `ceil(pow(2, log10(value)))` cell bucket.
     *
     * @param {number} value Positive count input.
     * @returns {number} Ordered cell count.
     * @private
     */
    static #cellCountFromLength(value) {
        return Math.ceil(Math.pow(2, Math.log10(Math.max(Number(value) || 0, 1e-12))))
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
