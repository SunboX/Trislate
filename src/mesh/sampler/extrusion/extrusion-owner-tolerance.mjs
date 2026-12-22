import { RetainedOwnerPcurve } from '../../../brep/pcurves/retained-owner-pcurve.mjs'
import { WorkingExtrusionGeometry } from './working-geometry.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../sampling/overrides/edge-point-access.mjs'
import { PcurveEvaluation } from '../bspline/rails/curve-on-surface-evaluation.mjs'
import { WorkingTangentialCurve } from '../bspline/rails/working-tangential-curve-evaluation.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { transferParametricEdge } from '../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveTrimmedCurveParameterRange } from '../geometry/bounds/curve-parameters.mjs'
import { measureSharedParameterPcurveTolerance } from '../pcurves/shared-parameter-validation.mjs'

/**
 * Measures a transferred extrusion trim against its stored, same-range pcurve.
 * Edge validation samples both adaptors on the physical 3D curve's working interval.
 * @param {object} edge Owner-local trim edge.
 * @param {object} surface Extrusion support in source coordinates.
 * @param {object} options Transfer precision, owner face and unit context.
 * @returns {number|null} Tolerance in source units, or null for an unsupported pcurve.
 */
export function resolveExtrusionOwnerTolerance(edge, surface, options) {
    const curve = AnalyticGeometry.describeCurve(edge?.curve)
    if (surface?.type !== 'linear_extrusion' || !curve) {
        return null
    }
    const scale = Number(options.workingLengthScale ?? options.lengthUnitScale ?? 1)
    const settings = { ...options, lengthUnitScale: scale }
    let pcurve = RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface)
    let workingCurve
    let domain
    if (pcurve) {
        // Validate the stored curve pair even when a straight 3D curve projects
        // to a curved 2D curve on the extrusion.
        const transfer = transferParametricEdge(edge, settings, curve)
        workingCurve = transfer.curve
        domain = transfer.range
    } else {
        if (curve.type !== 'bspline_curve') {
            return null
        }
        settings.edgeOwnerSamplingInputs ??= EdgePointAccess.buildEdgeOwnerSamplingInputs([settings.owningFace].filter(Boolean))
        const evaluation = PcurveEvaluation.resolveOwnerEvaluation(edge, curve, surface, {
            ...settings,
            endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
            reverseProjectionWalk: BsplineRailSampling.shouldReverseStoredPcurveProjectionWalk(edge, settings, surface)
        })
        if (!evaluation?.pcurve) {
            return null
        }
        pcurve = evaluation.pcurve
        domain = resolveTrimmedCurveParameterRange(edge, curve, settings)
        workingCurve = WorkingTangentialCurve.buildOrderedCurve(curve, scale)
    }
    const { workingSurface } = WorkingExtrusionGeometry.buildExtrusion(surface, [], settings)
    const workingPcurve = pcurve.workingUnitPcurve ?? pcurve
    const tolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, workingPcurve, { domain })
    return tolerance === null ? null : tolerance / scale
}
