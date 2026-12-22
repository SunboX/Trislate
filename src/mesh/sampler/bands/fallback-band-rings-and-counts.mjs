import { ClosedCircleEdgeSampling } from '../geometry/closed-circle-edge-sampling.mjs'
import { SurfaceRings } from './surface-ring-sampling.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { SurfaceBandStitching } from './fallback-band-stitching.mjs'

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
