import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/**
 * Includes the retained curve's endpoint deviation in its topological edge deflection.
 *
 * Deflection calculation(mesh edge) measures the 3D curve at the topology access range
 * against the topological vertices before the tessellator halves that deflection. Topology repair may
 * retain a range whose curve endpoints differ from those vertices; projecting the vertices again
 * would erase precisely the deviation that the algorithm uses here.
 *
 * @param {object} edge Oriented topological edge with independent vertex coordinates.
 * @param {object} curve Underlying curve in document coordinates.
 * @param {object} settings Unhalved edge meshing settings.
 * @param {number[]|null} [edgeRange=null] Retained parameters in topological traversal order.
 * @returns {object} Settings including the endpoint deviation, or the original settings.
 */
export function resolveEdgeEndpointDeflectionSettings(edge, curve, settings, edgeRange = null) {
    const range = edgeRange ?? TransferredEdgeRange.resolveEdgeParameterRange(edge)
    if (!range || !curve || !Array.isArray(edge?.start) || !Array.isArray(edge?.end)) {
        return settings
    }
    const workingScale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const workingCurve = scaleCurveForEndpointEvaluation(curve, workingScale)
    let workingGap = 0
    for (const [index, vertex] of [edge.start, edge.end].entries()) {
        const parameter = curve.type === 'line' ? range[index] * workingScale : range[index]
        const point = workingCurve.type === 'bspline_curve'
            ? BsplineCurve.evaluateParametricPosition(workingCurve, parameter)
            : CurveGeometry.evaluatePoint(workingCurve, parameter)
        const dx = point[0] - vertex[0] * workingScale
        const dy = point[1] - vertex[1] * workingScale
        const dz = point[2] - vertex[2] * workingScale
        workingGap = Math.max(workingGap, Math.sqrt(dx * dx + dy * dy + dz * dz))
    }
    const gap = workingGap / workingScale
    if (!Number.isFinite(gap) || gap <= (Number(settings?.linearDeflection) || 0)) {
        return settings
    }
    return {
        ...settings,
        linearDeflection: gap,
        workingLinearDeflection: workingGap,
        workingDeflectionSource: gap
    }
}

/**
 * Converts supporting curve lengths before point evaluation endpoint evaluation.
 *
 * @param {object} curve Source curve descriptor.
 * @param {number} scale Document-to-working scale.
 * @returns {object} Curve descriptor in working coordinates.
 * @private
 */
function scaleCurveForEndpointEvaluation(curve, scale) {
    if (curve.type === 'bspline_curve') {
        return scale === 1 ? curve : { ...curve, controlPoints: curve.controlPoints.map((point) => point.map((value) => value * scale)) }
    }
    const result = { ...curve, origin: curve.origin?.map((value) => value * scale) }
    if (curve.type === 'line') {
        result.direction = resolveTransferredLineDirection(curve, scale)
    }
    for (const key of ['radius', 'majorRadius', 'minorRadius', 'focal']) {
        if (Number.isFinite(curve[key])) {
            result[key] = curve[key] * scale
        }
    }
    return result
}
