import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { CircularRailSampling } from './circular-rail-parameters.mjs'

/** Samples and aligns parameter rings and stitches adjacent rows. */
export class SurfaceRings {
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
