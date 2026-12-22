import { ParameterAlignment } from '../../pcurves/parameter-alignment/repair.mjs'
import { TransferredEdgeRange } from '../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { BsplinePcurveWalk } from '../projected-pcurves/projection-walk.mjs'
import { trimMatchingDomainPcurve } from '../../pcurves/matching-domains.mjs'
import { createValidationSurfaceContext } from '../../../validation-adaptor-scope.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'
import { resolveOrderedWorkingBsplineSurface } from '../../../../brep/surfaces/bspline/adaptors/working-surface.mjs'
import { selectSharedParameterCurve } from '../../pcurves/parameter-alignment/curve-selection.mjs'

/**
 * Repairs retained pcurves of topology edges whose split cleared shared parameterization.
 * Edge repair validates the existing representation against boundary construction's repaired
 * copy; a shortened edge keeps the original pcurve until that comparison wins.
 * @param {object[]} edges Topological edge occurrences.
 * @param {object[][]} chains Retained pcurve sample chains.
 * @param {object} surface Source-unit B-spline support.
 * @param {object} settings Working units and edge tolerances.
 * @param {Function} sampleChains Existing raw pcurve sampler.
 * @returns {object[][]} Chains resampled only when the repair replaces a pcurve.
 */
export function alignBsplineWireParameters(edges, chains, surface, settings, sampleChains) {
    const result = chains.slice()
    for (let index = 0; index < edges.length; index += 1) {
        const edge = edges[index]
        const pcurve = chains[index][0]?.pcurve
        const sourceCurve = AnalyticGeometry.describeCurve(edge.curve)
        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
        if (
            edge.sharedParameter !== false ||
            !['bspline_curve', 'circle'].includes(sourceCurve?.type) ||
            pcurve?.type !== 'bspline_curve' ||
            !range
        ) {
            continue
        }
        const working = sourceCurve.type === 'bspline_curve'
            ? BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(sourceCurve, surface, settings)
            : {
                  curve: transferParametricEdge(edge, settings, sourceCurve).curve,
                  surface: resolveOrderedWorkingBsplineSurface(surface, Number(settings.lengthUnitScale) || 1)
              }
        const curve = { ...working.curve, domain: range.slice().sort((a, b) => a - b) }
        // Edge repair invokes edge range alignment on its copy after periodic wire shift correction
        // has transformed the original pcurve. Trimming before those shifts
        // changes the control points through floating-point cancellation.
        const deferred = pcurve.deferredMatchingDomain
        const retained = deferred
            ? { ...trimMatchingDomainPcurve(deferred.curve, deferred.interval, deferred.domain, 1e-7), domain: curve.domain.slice() }
            : { ...pcurve, domain: curve.domain.slice() }
        const scale = Math.max(Number(settings.lengthUnitScale) || 1, 1e-12)
        const tolerance = Math.max(1e-7, (Number(settings.edgeToleranceById?.get(edge.id)) || 0) * scale)
        const repair = ParameterAlignment.alignBsplineParameters(
            curve, working.surface, retained, tolerance, {}, createValidationSurfaceContext(working.surface)
        )
        if (!repair) {
            continue
        }
        const selected = selectSharedParameterCurve(curve, working.surface, retained, repair)
        if (globalThis.process?.env?.TRACE_CAD_PARAMETER_ALIGNMENT === '1') {
            console.error('TRACE_PARAMETER_ALIGNMENT', JSON.stringify({
                edgeId: edge.id, sourceEdgeId: edge.sourceEdgeId, range: curve.domain, tolerance,
                originalDegree: pcurve.degree, originalPoles: pcurve.controlPoints.length,
                degree: selected.curve.degree, poles: selected.curve.controlPoints.length,
                toleranceReached: repair.toleranceReached, replaced: selected.curve !== retained
            }))
        }
        if (selected.curve === retained) {
            continue
        }
        const workingPoints = selected.curve.controlPoints.map((point) => [point[0], point[1], 0])
        const replacement =
            deferred && pcurve.workingUnitPcurve
                ? {
                      ...selected.curve,
                      controlPoints: workingPoints.map((point) => point.map((value, axis) => value / (pcurve.parameterScaleFactor?.[axis] ?? 1))),
                      workingUnitPcurve: { ...selected.curve, controlPoints: workingPoints },
                      parameterScaleFactor: pcurve.parameterScaleFactor
                  }
                : { ...selected.curve, controlPoints: workingPoints }
        const sampled = sampleChains([edge], surface, settings, { retainedPcurves: new Map([[edge, replacement]]) })
        if (sampled[0]?.length >= 2) {
            result[index] = sampled[0]
        }
    }
    return result
}
