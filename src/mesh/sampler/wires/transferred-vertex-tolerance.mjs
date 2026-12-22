import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { StepEdgeParameters } from '../../../brep/transfer/edge-parameter.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'

/**
 * Applies the STEP transfer projection tolerance for one shared topological vertex.
 *
 * @param {object} previousEdge Previous incident edge.
 * @param {object} currentEdge Current incident edge.
 * @param {number} sharedVertexId Shared STEP vertex id.
 * @param {number} baseTolerance Base tolerance in document coordinates.
 * @param {object} settings Transfer units and projection precision.
 * @returns {number} Largest local vertex-to-curve projection tolerance.
 * @private
 */
export function resolveTransferredCurveVertexTolerance(previousEdge, currentEdge, sharedVertexId, baseTolerance, settings) {
    let tolerance = baseTolerance
    for (const edge of [previousEdge, currentEdge]) {
        const point = edge?.startVertexId === sharedVertexId ? edge?.start : edge?.endVertexId === sharedVertexId ? edge?.end : null
        let curve = AnalyticGeometry.describeCurve(edge?.curve ?? null)
        if (!Array.isArray(point) || !curve) {
            continue
        }

        const range = TransferredEdgeRange.resolveEdgeParameterRange(edge)
        if (curve.type === 'line' && range) {
            curve = { ...curve, direction: resolveTransferredLineDirection(curve, settings?.lengthUnitScale ?? 1) }
        }
        const parameter = range?.[edge.startVertexId === sharedVertexId ? 0 : 1] ??
            (curve.type === 'bspline_curve'
                ? StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, settings)
                : CurveGeometry.findClosestParameter(curve, point))
        if (!Number.isFinite(parameter)) {
            continue
        }
        const curvePoint = CurveGeometry.evaluatePoint(curve, parameter)
        const distance = Math.hypot(
            curvePoint[0] - point[0],
            curvePoint[1] - point[1],
            curvePoint[2] - point[2]
        )
        if (Number.isFinite(distance)) {
            tolerance = Math.max(tolerance, distance * 1.000001)
        }
    }
    return tolerance
}
