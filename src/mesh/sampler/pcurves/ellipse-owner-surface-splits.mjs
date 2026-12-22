import { EllipseSampleParameters } from '../sampling/ellipse-sample-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { TangentialDeflection } from '../bspline/rails/tangential-deflection.mjs'
import { AnalyticPcurveProjection } from './projected-analytic-curve-on-bspline-surface.mjs'
import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { WorkingPoint } from '../geometry/working-point.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { buildRetainedPcurveEvaluation } from './retained-pcurve-evaluation.mjs'
import { resolveFaceRepairSettings } from '../wires/face-topology-repair-precision.mjs'
import { orderMeshingPcurveOwners } from '../wires/meshing-owner-order.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'

/**
 * Refines the shared ellipse polygon through every supported retained owner pcurve.
 * Pcurve deflection refinement runs after curve sampling for all curve types;
 * an ellipse's accurate 3D polygon alone does not bound the surface at UV midpoints.
 * @param {object} edge Oriented topological ellipse.
 * @param {object} settings Edge budget and all incident face occurrences.
 * @param {number[][]} points Initial curve sampling polygon in edge orientation.
 * @returns {number[][]} Shared polygon including surface-driven insertions.
 */
export function refineEllipseEdgeSamplesByOwnerSurfaces(edge, settings, points) {
    const ellipse = AnalyticGeometry.describeCurve(edge?.curve)
    if (ellipse?.type !== 'ellipse' || points.length < 2) {
        return points
    }
    const owners = orderMeshingPcurveOwners(
        (settings?.edgeOwnerSamplingInputs?.get(edge.id) ?? []).filter((owner) => owner.surface?.type === 'bspline_surface')
    )
    if (owners.length === 0) {
        return points
    }
    let parameters = points.map((point) => EllipseSampleParameters.getRetainedParameter(point, ellipse))
    if (parameters.some((parameter) => !Number.isFinite(parameter))) {
        return points
    }
    // Loop sampling omits a closed edge's terminal vertex. Curve tessellation
    // snapshots both endpoints before splitting every pcurve, including the
    // closing interval of a reversed ellipse.
    const domain = resolvePeriodicAnalyticEdgeDomain(edge, ellipse, settings)
    const terminal = domain?.[edge.curveMatchesEdgeOrientation === false ? 0 : 1]
    const closed = edge.startVertexId != null && edge.startVertexId === edge.endVertexId
    const restoreTerminal = closed && Number.isFinite(terminal) && parameters.at(-1) !== terminal
    if (restoreTerminal) {
        parameters = [...parameters, terminal]
    }
    const splitSettings = EdgeSamplingSettings.usesPreciseCurveMeshingSettings(settings)
        ? { ...settings, linearDeflection: settings.linearDeflection * 2 }
        : settings
    let refined = parameters.slice()
    for (const owner of owners) {
        const ownerSettings = resolveFaceRepairSettings(owner, settings)
        const samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(
            owner.edge,
            owner.surface,
            ownerSettings,
            [owner.edge.start, owner.edge.end],
            {
                endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(owner.edge, ownerSettings, owner.surface),
                reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(owner.edge, ownerSettings, owner.surface)
            }
        )
        const evaluation = buildRetainedPcurveEvaluation(samples[0]?.pcurve)
        if (!evaluation) {
            continue
        }
        refined = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(refined, ellipse, owner.surface, splitSettings, {
            evaluation,
            // The mesher records this count before visiting the first pcurve owner.
            initialNodeCount: parameters.length
        })
    }
    if (refined.length === parameters.length) {
        return points
    }
    const retainedPoints = new Map(points.map((point, index) => [parameters[index], point]))
    const scale = Number(settings.lengthUnitScale) || 1
    const workingEllipse = {
        ...ellipse,
        origin: ellipse.origin.map((value) => value * scale),
        majorRadius: ellipse.majorRadius * scale,
        minorRadius: ellipse.minorRadius * scale
    }
    if (restoreTerminal) {
        refined.pop()
    }
    return refined.map(
        (parameter) =>
            retainedPoints.get(parameter) ??
            EllipseSampleParameters.retainParameter(
                WorkingPoint.retain(AnalyticGeometry.evaluateEllipsePoint(ellipse, parameter), AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter), scale),
                ellipse,
                parameter
            )
    )
}
