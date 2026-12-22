import { TransferredEdgeRange } from '../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { PcurveEvaluation } from './curve-on-surface-evaluation.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../../../brep/transfer/line-direction.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/analytic-edge-domain.mjs'
import { evaluateProjectionCurveEndpoints } from './projection-curve-endpoints.mjs'
import { resolveStepNonperiodicConicWorkingRange } from '../../../../brep/transfer/nonperiodic-conic-range.mjs'

/**
 * Reads source-order endpoint UVs retained by the generated-pcurve cache.
 *
 * When line fitting succeeds, the solver caches the raw four-probe endpoint results even if the stored
 * pcurve is subsequently normalized as a line. A rejected line check continues through dense
 * approximation and caches the final stored pcurve endpoints instead.
 *
 * @param {object|null|undefined} pcurve Stored pcurve descriptor.
 * @returns {number[][]|null} Source-start and source-end UVs.
 * @private
 */
export function resolveStoredPcurveEndpointUvs(pcurve) {
    const endpointLineProbes = pcurve?.degree === 1 || pcurve?.type === 'line' ? pcurve?.endpointLineProjectionState?.probes : null
    if (
        Array.isArray(endpointLineProbes) &&
        endpointLineProbes.length === 4 &&
        Array.isArray(endpointLineProbes[0]) &&
        Array.isArray(endpointLineProbes[3])
    ) {
        return [WorkingUv.clone(endpointLineProbes[0]), WorkingUv.clone(endpointLineProbes[3])]
    }

    if (pcurve?.projectionEndpointUvs?.length === 2) {
        return pcurve.projectionEndpointUvs.map((uv) => WorkingUv.clone(uv))
    }

    const controlPoints = pcurve?.controlPoints
    if (!Array.isArray(controlPoints) || controlPoints.length === 0) {
        return null
    }

    const first = controlPoints[0]
    const last = controlPoints[controlPoints.length - 1]
    if (!Array.isArray(first) || !Array.isArray(last)) {
        return null
    }
    return [first.slice(0, 2), last.slice(0, 2)]
}

/**
 * Resolves the actual 3D curve endpoints the solver stores in its projected-pcurve sample array.
 *
 * @param {object} edge Oriented edge descriptor.
 * @param {{lengthUnitScale?: number, modelPrecision?: number}|null} [settings=null] STEP transfer settings.
 * @param {object|null} [surface=null] Owner support selecting transferred analytic intervals.
 * @returns {{first: number[], last: number[]}|null} Curve-order endpoints or `null`.
 * @private
 */
export function resolveStoredPcurveCurveEndpoints(edge, settings = null, surface = null) {
    let curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
    if (!curve || !Array.isArray(edge?.start) || !Array.isArray(edge?.end)) {
        return null
    }
    if (curve.type === 'line' && TransferredEdgeRange.resolveEdgeParameterRange(edge)) {
        curve = { ...curve, direction: resolveTransferredLineDirection(curve, settings?.lengthUnitScale ?? 1) }
    }
    const scale = Math.abs(LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1))

    // Curve projection onto a surface caches the source curve's complete retained interval.
    // A closed conic has separate evaluations at its first and last parameters,
    // even when both topological vertices refer to the same point.
    if (['circle', 'ellipse'].includes(curve.type)) {
        const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        return domain ? evaluateProjectionCurveEndpoints(curve, domain, scale) : null
    }
    if (['hyperbola', 'parabola'].includes(curve.type)) {
        const domain = resolveStepNonperiodicConicWorkingRange(edge, curve, scale).sort((first, last) => first - last)
        return evaluateProjectionCurveEndpoints(curve, domain, scale, true)
    }
    const [startParameter, endParameter] = TransferredEdgeRange.resolveEdgeParameterRange(edge) ?? [
        curve.type === 'bspline_curve'
            ? PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.start, settings)
            : CurveGeometry.findClosestParameter(curve, edge.start),
        curve.type === 'bspline_curve'
            ? PcurveEvaluation.resolveCurveEndpointParameter(curve, edge.end, settings)
            : CurveGeometry.findClosestParameter(curve, edge.end)
    ]
    if (!Number.isFinite(startParameter) || !Number.isFinite(endParameter)) {
        return null
    }

    const { first: startPoint, last: endPoint } = evaluateProjectionCurveEndpoints(curve, [startParameter, endParameter], scale)
    return edge.curveMatchesEdgeOrientation === false ? { first: endPoint, last: startPoint } : { first: startPoint, last: endPoint }
}
