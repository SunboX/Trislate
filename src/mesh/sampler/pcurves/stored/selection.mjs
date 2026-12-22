import { PcurveEvaluation } from '../../bspline/rails/curve-on-surface-evaluation.mjs'
import { AnalyticPcurveProjection, resolvePeriodicAnalyticEdgeDomain } from '../projected-analytic-curve-on-bspline-surface.mjs'
import { WorkingTangentialCurve } from '../../bspline/rails/working-tangential-curve-evaluation.mjs'
import { PcurveCache } from '../../bspline/projected-pcurves/cache/pcurve.mjs'
import { resolveTrimmedCurveParameterRange } from '../../geometry/bounds/curve-parameters.mjs'
import { measureSharedParameterPcurveTolerance } from '../shared-parameter-validation.mjs'
import { withBsplineSurfaceEvaluationContext } from '../../../../brep/surfaces/bspline/evaluation/surface-evaluation-context.mjs'

/**
 * Applies pcurve validation's trial of a generated replacement.
 * The threshold is min(1, 2 * read precision), independent of later shared edge
 * tolerances. Missing pcurve construction wins only when its measured tolerance is smaller.
 * @param {object} edge Owner-local supplied edge.
 * @param {object} curve Source 3D curve descriptor.
 * @param {object} surface Source B-spline support.
 * @param {object} settings Working units, read precision and projection continuation.
 * @param {object} original edge range alignment supplied pcurve in working parameters.
 * @param {object|null} [check=null] Private trial for a freshly segmented supplied representation.
 * @param {{measurement: {first: number, last: number, scale: number, tolerance: number|null}|null}|null} [transfer=null]
 *     Private record for this exact supplied 2D curve, updated with its most recent edge validation measurement.
 * @returns {boolean} Whether the importer retains the supplied representation.
 */
export function isStoredPcurvePreferred(edge, curve, surface, settings, original, check = null, transfer = null) {
    const scale = Number(settings.workingLengthScale ?? settings.lengthUnitScale ?? 1)
    const precision = Number(settings.modelPrecision) > 0 ? Number(settings.modelPrecision) : 1e-7 / scale
    const domain =
        curve.type === 'line'
            ? AnalyticPcurveProjection.resolveLineEdgeDomain(edge, curve, settings)
            : ['circle', 'ellipse'].includes(curve.type)
              ? resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
              : resolveTrimmedCurveParameterRange(edge, curve, settings)
    // Edge validation uses the basis interval, which can differ from the oriented 3D curve range used
    // for edge range alignment. A replacement trial still needs the current owner's projection seeds.
    const saved = transfer?.measurement
    const repeated =
        saved &&
        domain?.length === 2 &&
        Object.is(saved.first, domain[0]) &&
        Object.is(saved.last, domain[1]) &&
        Object.is(saved.scale, scale)
    const threshold = Math.min(1, 2 * precision * scale)
    if (repeated && (saved.tolerance === null || saved.tolerance <= threshold)) {
        return true
    }
    const workingCurve =
        curve.type === 'bspline_curve'
            ? WorkingTangentialCurve.buildOrderedCurve(curve, scale)
            : AnalyticPcurveProjection.buildWorkingAnalyticCurve(curve, scale)
    const workingSurface =
        scale === 1
            ? surface
            : {
                  ...surface,
                  controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
              }
    return withBsplineSurfaceEvaluationContext(workingSurface, () => {
        const tolerance = repeated
            ? saved.tolerance
            : PcurveCache.measureTransferredStoredPcurve(check, curve, surface, domain, scale, () =>
                  measureSharedParameterPcurveTolerance(workingCurve, workingSurface, original, { domain })
              )
        if (transfer && !repeated && domain?.length === 2) {
            transfer.measurement = { first: domain[0], last: domain[1], scale, tolerance }
        }
        if (tolerance === null || tolerance <= threshold) {
            return true
        }
        const projectionSettings = {
            ...settings,
            repairPrecision: precision,
            workingRepairPrecision: precision * scale
        }
        const generated =
            curve.type === 'bspline_curve'
                ? PcurveEvaluation.resolveOwnerEvaluation({ ...edge, pcurve: null }, curve, surface, projectionSettings)?.pcurve
                : AnalyticPcurveProjection.buildCurvePcurve(curve, surface, domain, projectionSettings)
        if (!generated) {
            return true
        }
        const generatedTolerance = measureSharedParameterPcurveTolerance(workingCurve, workingSurface, generated, { domain })
        // Pcurve validation compares topological tolerance on two temporary edges. Deviations below
        // Linear tolerance in working units tie, so the original supplied 2D curve is retained.
        return generatedTolerance === null || Math.max(1e-7, generatedTolerance) >= Math.max(1e-7, tolerance)
    })
}
