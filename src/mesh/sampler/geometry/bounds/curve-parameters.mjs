import { TransferredEdgeRange } from '../../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { CurveGeometry } from '../../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../../periodic/analytic-edge-domain.mjs'
import { resolveTransferredLineDirection } from '../../../../brep/transfer/line-direction.mjs'
import { transferParametricEdge } from '../../../../brep/transfer/parametric-edge-transfer.mjs'

/**
 * Resolves the trimmed parameter range of one edge on its supporting 3D curve.
 *
 * @param {object} edge Topological edge descriptor.
 * @param {object} curve Curve descriptor.
 * @param {{lengthUnitScale?: number}} [settings={}] Working-unit projection settings.
 * @returns {number[]} Increasing retained `[firstParameter, lastParameter]`.
 * @private
 */
export function resolveTrimmedCurveParameterRange(edge, curve, settings = {}) {
    const transferredRange = TransferredEdgeRange.resolveEdgeParameterRange(edge, 'curve')
    if (transferredRange) {
        return transferredRange
    }
    if (curve?.type === 'bspline_curve') {
        // Boundary construction validates the interval retained by STEP edge transfer. Reprojecting
        // its vertices with the generic closest-point solver changes the stored
        // pcurve endpoints and the tolerance later used for the 3D bounding box.
        const domain = CurveGeometry.domain(curve)
        return transferParametricEdge(
            { ...edge, start: edge?.start ?? CurveGeometry.evaluatePoint(curve, domain[0]), end: edge?.end ?? CurveGeometry.evaluatePoint(curve, domain[1]) },
            settings,
            curve
        ).range
    }
    if (curve?.type === 'line') {
        // 3D line is unbounded and its transferred unit direction is unit length. Its edge range is
        // the physical projection onto that line, including negative or distant parameters.
        // The generic [0, 1] sampling fallback is not a supporting-line domain.
        const direction = resolveTransferredLineDirection(curve, Number(settings.lengthUnitScale) || 1)
        if (!direction || !Array.isArray(curve.origin) || !Array.isArray(edge?.start) || !Array.isArray(edge?.end)) {
            return [NaN, NaN]
        }
        const first = projectOntoLine(edge.start, curve.origin, direction)
        const last = projectOntoLine(edge.end, curve.origin, direction)
        return [Math.min(first, last), Math.max(first, last)]
    }
    if (curve?.type === 'circle' || curve?.type === 'ellipse') {
        // STEP first orients the endpoint pair in the basis curve direction, then
        // 3D edge parameter adjustment/periodic interval adjustment retains that increasing interval. Sorting endpoint
        // angles instead measures the complementary arc, which may not lie on this face.
        const periodicRange = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        if (periodicRange) {
            return periodicRange
        }
    }
    const domain = CurveGeometry.domain(curve)
    const startParameter = CurveGeometry.findClosestParameter(curve, edge?.start ?? CurveGeometry.evaluatePoint(curve, domain[0]))
    const endParameter = CurveGeometry.findClosestParameter(curve, edge?.end ?? CurveGeometry.evaluatePoint(curve, domain[1]))

    if (!Number.isFinite(startParameter) || !Number.isFinite(endParameter)) {
        return domain.slice()
    }

    const lowerParameter = Math.min(startParameter, endParameter)
    const upperParameter = Math.max(startParameter, endParameter)
    return [Math.max(lowerParameter, domain[0]), Math.min(upperParameter, domain[1])]
}

/**
 * Projects a point onto a transferred line: the dot product of `point - origin` with the unit
 * direction, accumulated from a zero sum in point order. Missing point slots are skipped exactly
 * as an `Array.prototype.reduce` traversal skips them.
 * @param {number[]} point Edge vertex in source coordinates.
 * @param {number[]} origin Line origin in the same coordinates.
 * @param {number[]} direction Transferred unit direction of the line.
 * @returns {number} Signed physical line parameter of the point.
 */
function projectOntoLine(point, origin, direction) {
    let sum = 0
    for (let axis = 0; axis < point.length; axis += 1) {
        if (axis in point) {
            sum = sum + (point[axis] - origin[axis]) * direction[axis]
        }
    }
    return sum
}

/**
 * Retains physical line parameters while measuring the source-space curve geometry.
 *
 * @param {object|null} curve Source curve descriptor.
 * @param {object} settings Unit settings.
 * @returns {object|null} Curve with the same normalized line direction used by STEP transfer.
 * @private
 */
export function resolveToleranceCurveDescriptor(curve, settings) {
    if (curve?.type !== 'line') {
        return curve
    }
    const direction = resolveTransferredLineDirection(curve, Number(settings.lengthUnitScale) || 1)
    return direction ? { ...curve, direction } : curve
}
