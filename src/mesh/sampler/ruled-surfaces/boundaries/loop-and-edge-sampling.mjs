import { RuledWireLoops } from './wire-loop-sampling.mjs'
import { AnalyticCurveTessellation } from './analytic-curve-tessellation.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplineRailSampling } from '../../bspline/rails/sampling-core.mjs'
import { EdgePointAccess } from '../../sampling/overrides/edge-point-access.mjs'
import { SharedEdgeSampling } from '../../sampling/shared-edge-classifier-sampling.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { RuledEdgeSampling } from './edge-point-sampling.mjs'
import { samplePeriodicMissingSeamEllipseEdge } from '../../periodic/ellipse-edge-sampling.mjs'

/** Samples ordered ruled boundary loops and their initial edge points. */
export class RuledBoundarySampling {
    /**
     * Samples an ordered boundary loop into a 3D point sequence.
     *
     * @param {object} bound Face bound descriptor.
     * @param {object|null} surface Analytic surface descriptor.
     * @param {object} settings Meshing settings.
     * @returns {number[][]} Loop points in world space.
     * @internal
     */
    static sampleLoopPoints(bound, surface, settings) {
        if (surface?.type === 'torus') {
            const torusLoop = RuledWireLoops.sampleToroidalLoopPoints(bound, surface, settings)
            if (torusLoop.length >= 3) {
                return torusLoop
            }
        }

        // 3D edge sampling keeps the physical vertex at each end
        // and samples the edge curve adaptor interval for every interior node.
        return RuledWireLoops.sampleBoundaryEdgeLoopPoints(bound?.edges ?? [], surface, settings)
    }

    /**
     * Samples a single topological edge into a point sequence.
     *
     * @param {object} edge Edge descriptor.
     * @param {object} surface Analytic surface descriptor.
     * @param {object} settings Meshing settings.
     * @param {{settings: object, owners: {preparedOwners: WeakMap}}|null} [edgeWalk=null] Shared circle preparations at this wire's edge budget.
     * @returns {number[][]} Sampled 3D points in edge traversal order.
     * @internal
     */
    static sampleInitialEdgePoints(edge, surface, settings, edgeWalk = null) {
        const analyticPoints = RuledEdgeSampling.sampleAnalyticEdgePoints(edge, surface, settings, edgeWalk)
        if (analyticPoints !== null) {
            return analyticPoints
        }

        if (edge.curveType === 'ELLIPSE') {
            const ellipse = AnalyticGeometry.describeCurve(edge.curve)
            if (ellipse?.type !== 'ellipse') {
                return []
            }

            const ownerSeamSplitPoints = samplePeriodicMissingSeamEllipseEdge(edge, ellipse, settings)
            if (ownerSeamSplitPoints) {
                return ownerSeamSplitPoints
            }

            return AnalyticCurveTessellation.sampleEllipseWithTangentialDeflection(edge, ellipse, EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings))
        }

        if (edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS') {
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            if (curve?.type !== 'bspline_curve') {
                return []
            }

            if (RuledEdgeSampling.isLinearTwoPoleBsplineCurve(curve)) {
                return [edge.start, edge.end]
            }

            if (edge.sourceKind === 'curve_bounded_surface') {
                return RuledEdgeSampling.sampleCurveBoundedSurfaceBsplineEdgePoints(edge, curve, settings)
            }

            const edgePolygon = EdgePointAccess.resolveEdgePointOverride(edge, settings)
            const edgeOverride = RuledEdgeSampling.canReuseBsplineSurfaceEdgeOverride(edge, surface, settings) ? edgePolygon : null
            if (edgeOverride) {
                return edgeOverride
            }

            const sharedPlaneCylinderPoints = SharedEdgeSampling.sampleSharedPlaneCylinderBsplineClassifierEdgePoints(edge, surface, settings)
            if (sharedPlaneCylinderPoints.length >= 2) {
                return sharedPlaneCylinderPoints
            }

            // Curve tessellation uses the transferred edge and pcurve deflection,
            // independently of support-family or wire-edge counts.
            return BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgePoints(edge, surface, settings)
        }

        return []
    }

}
