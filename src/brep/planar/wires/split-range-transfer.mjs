import { BsplineCurveProjection } from '../../surfaces/bspline/projection/curve-projection.mjs'
import { StepEdgeParameters } from '../../transfer/edge-parameter.mjs'
import { BsplineCurve } from '../../surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CircularCurveParameters } from '../../curves/circular-point-parameter.mjs'
import { CurveGeometry } from '../../surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../placement/vector3-utils.mjs'
import { createPlanarBsplineAdaptor } from '../geometry/bspline-adaptor.mjs'

/**
 * Applies projected edge range transfer for a planar split.
 * Its linear interval is reconstructed through alpha/beta even when the old 2D
 * and 3D ranges agree. 2D curve endpoint values use a fresh trimmed adaptor.
 * @param {object} edge Transferred edge with independent spatial geometry.
 * @param {number[]} range Proposed pcurve child interval.
 * @param {number} tolerance Split precision.
 * @param {object} surface Plane in source coordinates.
 * @param {number} scale Working units per source unit.
 * @returns {number[]} Retained child interval.
 */
export function transferPlanarSplitRange(edge, range, tolerance, surface, scale) {
    const curve = edge.spatialCurve ?? edge.curve
    const pcurve = edge.pcurve
    const adaptor = pcurve.type === 'bspline_curve' ? createPlanarBsplineAdaptor(pcurve, edge.range) : null
    const precision = Math.max(1e-7, (edge.sourceEdge.healedEdgeTolerance ?? 0) * scale)
    const span = edge.range[1] - edge.range[0]
    const fractions = range.map((parameter) => (parameter - edge.range[0]) / span)
    const linear = fractions.map((fraction) => edge.range[0] + fraction * (edge.range[1] - edge.range[0]))
    // The base parameter interval transfer delegates to edge range copy with
    // alpha/beta too. Returning the unrounded input bypasses arithmetic.
    if (edge.sharedParameter !== false && precision < tolerance) {
        return linear
    }
    const points = range.map((parameter) => {
        const uv = adaptor ? adaptor.value(parameter) : (pcurve.evaluateUv ?? edge.value2d)(parameter)
        return surface.origin.map((coordinate, axis) => uv[0] * surface.xAxis[axis] + uv[1] * surface.yAxis[axis] + coordinate * scale)
    })
    const projections = []
    const projected = points.map((point, index) => {
        if (curve.type === 'bspline_curve') {
            // Parameter range transfer uses seeded curve projection on the existing bounded 3D curve adaptor.
            // Try its seeded local curve distance search before the bounded Project fallback;
            // the STEP 3D curve projector would extend the interval again.
            const local = BsplineCurveProjection.solveGeometricCurveLocalRoot(curve, point, linear[index], edge.range, precision, edge.range)
            const fallback = local ? null : StepEdgeParameters.projectBoundedBsplineAdaptor({ ...curve, domain: edge.range }, point, precision)
            projections[index] = local ? Math.sqrt(local.distance) : fallback?.distance
            return local?.parameter ?? fallback?.parameter ?? null
        }
        return curve.type === 'line'
            ? Vector3.dot(
                  curve.direction,
                  point.map((value, axis) => value - curve.origin[axis])
              )
            : CircularCurveParameters.projectPointParameterInRange(curve, point, ...edge.range)
    })
    // Parameter range transfer uses parameter tolerance for collapsed intervals and
    // relative endpoint flags, and linear tolerance for 3D acceptance.
    const useLinear = projected.every((parameter) => parameter !== null) && Math.abs(projected[0] - projected[1]) < 1e-9
    return projected
        .map((parameter, index) => {
            if (parameter === null || useLinear || (index === 0 ? fractions[0] < 1e-9 : 1 - fractions[1] < 1e-9)) {
                return linear[index]
            }
            const linearPoint =
                curve.type === 'bspline_curve'
                    ? BsplineCurve.evaluateParametricPosition(curve, linear[index], { clampParameter: false })
                    : CurveGeometry.evaluatePoint(curve, linear[index])
            const linearDistance = distance(linearPoint, points[index])
            const projectedDistance = projections[index] ?? distance(CurveGeometry.evaluatePoint(curve, parameter), points[index])
            return linearDistance <= projectedDistance || (linearDistance < precision && linearDistance <= 2 * projectedDistance)
                ? linear[index]
                : parameter
        })
        .sort((first, last) => first - last)
}

/**
 * Computes 3D point distance in coordinate order.
 * @param {number[]} first First sequence in the calculation.
 * @param {unknown[]} second Second sequence in the calculation.
 * @returns {number} Value.
 */
function distance(first, second) {
    const x = first[0] - second[0],
        y = first[1] - second[1],
        z = first[2] - second[2]
    return Math.sqrt(x * x + y * y + z * z)
}
