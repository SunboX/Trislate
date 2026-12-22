import { CylinderStoredPcurve } from '../../cylinder/stored-pcurve.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { PcurveEvaluation } from './curve-on-surface-evaluation.mjs'
import { BsplineRailSampling, resolveStoredPcurveEndpointUvs } from './sampling-core.mjs'
import { buildStoredPcurveEvaluation } from '../../pcurves/stored/boundary.mjs'
import { buildPlanarBsplinePcurve } from '../../planar/curve-pcurve.mjs'

/**
 * Projects the authoritative stored pcurve before any polygon is tessellated.
 * Boundary analysis needs this geometry and range for support boxes without a mesh budget.
 * @param {object} edge Source B-spline edge occurrence.
 * @param {object} curve Source curve descriptor.
 * @param {object} surface Hosting surface descriptor.
 * @param {object} settings Transfer precision, owner context and units.
 * @param {object} [options={}] Optional retained evaluation and endpoint seeds.
 * @returns {{evaluation:object|null,domain:number[]|null,endpointProjectionSeeds:object}} Stored projection, increasing edge range and shared endpoint seeds.
 */
export function projectBsplineEdgePcurve(edge, curve, surface, settings, options = {}) {
    const trimmedDomain = PcurveEvaluation.resolveEdgeTrimmedDomain(edge, curve, settings)
    // Reconstruction can derive the 3D spline from this occurrence's pcurve. Meshing
    // discretizes the stored curve on its selected seam bank at the polygon parameters.
    if (!options.retainedEvaluation && edge.composedCylinderPcurve) {
        const evaluation = CylinderStoredPcurve.resolveComposedPcurveEvaluation(edge, surface, settings, trimmedDomain)
        if (evaluation) {
            return { evaluation, domain: trimmedDomain, endpointProjectionSeeds: null }
        }
    }
    const projectionEdge = TransferredEdgeRange.resolvePcurveProjectionEdge(edge)
    const projectionDomain =
        projectionEdge === edge ? trimmedDomain : PcurveEvaluation.resolveEdgeTrimmedDomain(projectionEdge, curve, settings)
    const projectionEndpointSeeds =
        options.endpointProjectionSeeds ?? BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    const debugProjectedPcurveEdge =
        typeof process !== 'undefined' && process?.env?.DEBUG_PROJECTED_PCURVE_EDGE_ID === String(edge?.id ?? '')
    if (debugProjectedPcurveEdge) {
        console.error(
            'DEBUG_PROJECTED_PCURVE_STATE',
            JSON.stringify({
                edgeId: edge?.id ?? null,
                trimmedDomain,
                reverseProjectionWalk:
                    options.reverseProjectionWalk ??
                    BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface),
                projectionEndpointSeeds
            })
        )
    }
    const retainedRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
    const evaluation =
        options.retainedEvaluation ??
        (surface?.type === 'bspline_surface' && edge?.pcurve ? buildStoredPcurveEvaluation(edge, surface, settings) : null) ??
        (surface?.type === 'plane' && retainedRange
            ? buildPlanarBsplinePcurve(curve, surface, { adaptorBounds: retainedRange })
            : PcurveEvaluation.shouldUseGenericBsplineEvaluation(surface)
              ? // The projection fields are evaluated here, in their former order, and merged into the
                // settings copies resolveOwnerEvaluation builds; it no longer needs a separate full copy.
                PcurveEvaluation.resolveOwnerEvaluation(projectionEdge, curve, surface, settings, undefined, {
                    debugEdgeId: edge?.id ?? null,
                    trimmedDomain: projectionDomain,
                    reverseProjectionWalk:
                        options.reverseProjectionWalk ??
                        BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface),
                    endpointProjectionSeeds: projectionEndpointSeeds,
                    endpointProjectionCache:
                        options.endpointProjectionCache ??
                        BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface)
                })
              : null)
    const projectedEndpointUvs = resolveStoredPcurveEndpointUvs(
        surface.type === 'cone' && BsplineRailSampling.resolveExplicitStoredPcurveProjectionCache(settings, surface) !== null
            ? (evaluation?.pcurve?.workingUnitPcurve ?? evaluation?.pcurve)
            : evaluation?.pcurve
    )
    if (projectedEndpointUvs && !options.retainedEvaluation && !evaluation?.pcurve?.usesAnalyticProjection) {
        BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, projectedEndpointUvs, surface)
    }
    if (debugProjectedPcurveEdge) {
        console.error(
            'DEBUG_PROJECTED_PCURVE_RESULT',
            JSON.stringify({
                edgeId: edge?.id ?? null,
                projectedEndpointUvs,
                pcurveDebugEndpointProjectionSeeds: evaluation?.pcurve?.debugEndpointProjectionSeeds ?? null
            })
        )
    }
    return { evaluation, domain: trimmedDomain, endpointProjectionSeeds: projectionEndpointSeeds }
}
