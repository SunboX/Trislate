import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'

/**
 * Projects an analytic trim with pcurve construction's predecessor endpoint cache.
 * line fitting calls projection from the previous UV for a cached endpoint before fitting its line;
 * independent extrema projection loses the retained continuation representative.
 * @param {object} edge Oriented source edge.
 * @param {object} curve Analytic circle or ellipse descriptor.
 * @param {object} surface Owner support.
 * @param {number[]} domain Retained increasing parameter interval.
 * @param {object} settings Transfer units, precision and owner scope.
 * @returns {object|null} Generated retained pcurve.
 */
export function buildOwnerAnalyticPcurve(edge, curve, surface, domain, settings) {
    // A caller may give a fragment its own transferredParameterRange while
    // retaining the original edge's working range. Compare with the latter so
    // a fragment is not projected as though it were the complete edge.
    const current =
        TransferredEdgeRange.resolveWorkingEdgeParameterRange(edge, Number(settings.lengthUnitScale) || 1, 'curve') ??
        TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
    const projection = TransferredEdgeRange.resolveEdgeParameterRange(TransferredEdgeRange.resolvePcurveProjectionEdge(edge), 'curve')
    // Pcurve construction projects before shell assembly copies the 3D edge range.
    // The copied edge retains that pcurve even if its upper parameter rounds.
    const projectionDomain = current && projection && domain.every((value, index) => value === current[index]) ? projection : domain
    const pcurve = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, surface, ...projectionDomain, {
        ...settings,
        debugEdgeId: edge.id,
        reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface),
        endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    })
    if (pcurve?.projectionEndpointUvs) {
        BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, pcurve.projectionEndpointUvs, surface)
    }
    return pcurve
}
