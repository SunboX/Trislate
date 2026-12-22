import { CylinderStoredPcurve } from '../../cylinder/stored-pcurve.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { buildStoredPcurveEvaluation } from '../../pcurves/stored/boundary.mjs'
import { resolveCylinderPcurveDomain } from '../../cylinder/pcurve-domain.mjs'

/**
 * Distinguishes supplied pcurves retained by pcurve validation from regenerated analytic owners.
 * Rejected supplied curves enter the same stateful projector as missing pcurves;
 * their endpoint cache must therefore seed the following generated curve.
 * @param {object} edge Source edge occurrence.
 * @param {object} surface Owner support.
 * @param {object} settings Transfer precision and units.
 * @returns {boolean} Whether the supplied representation bypasses generated projection.
 * @private
 */
export function retainsSuppliedOwnerPcurve(edge, surface, settings) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (surface?.type === 'bspline_surface') {
        // Pcurve validation's independent replacement trial precedes the face wire's
        // generated-pcurve cache. Rejected supplied curves participate in that
        // later cache exactly like missing curves.
        return (
            buildStoredPcurveEvaluation(edge, surface, {
                ...settings,
                edgeOwnerSamplingInputs: null,
                storedPcurveProjectionCache: [],
                storedPcurveProjectionSurface: surface
            }) !== null
        )
    }
    if (surface?.type !== 'cylinder' || !['circle', 'line'].includes(curve?.type)) {
        return true
    }
    const interval = resolveCylinderPcurveDomain(edge, curve, settings)
    if (!interval) {
        return true
    }
    return (
        CylinderStoredPcurve.buildStoredCylinderPcurve(
            edge,
            surface,
            {
                ...settings,
                workingCurveDomain: interval.workingCurveDomain
            },
            interval.domain
        ) !== null
    )
}
