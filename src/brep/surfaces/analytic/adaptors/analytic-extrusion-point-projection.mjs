import { ExtrusionIsoProjection } from './analytic-extrusion-isos.mjs'
import { BsplineSurfaceExtrema } from '../../bspline/extrema/surface-extrema.mjs'
import { evaluateBsplineExtrusionAdaptorDerivativeState } from '../../bspline/adaptors/extrusion-adaptor.mjs'
import { evaluateEllipseDerivatives } from '../conics/ellipse-derivatives.mjs'

/**
 * Applies point-to-surface projection after extrusion extrema.
 * Newton surface projection's successful status does not replace the extremum unless its
 * recomputed distance is strictly smaller. Isocurve projection uses the same tie rule.
 * @param {object} surface Transferred conic or B-spline extrusion.
 * @param {number[]} point Target point in working units.
 * @param {number} precision pcurve construction's working projection precision.
 * @returns {{uv: number[], distance: number}|null} Representative, or unsupported analytic geometry.
 */
export function projectPointOnAnalyticExtrusion(surface, point, precision) {
    // Begin curve projection at the linear tolerance.
    precision = Number.isFinite(precision) && precision > 0 ? precision : 1e-7
    const spline = surface?.basisCurve?.type === 'bspline_curve'
    const extremum = spline
        ? BsplineSurfaceExtrema.projectPointToLinearExtrusionExtrema(surface, point, { precision })
        : ExtrusionIsoProjection.projectExtremum(surface, point)
    if (!extremum) {
        return null
    }
    let uv = extremum.uv
    let distance = pointDistance(point, ExtrusionIsoProjection.evaluateProjectionPoint(surface, uv))
    if (distance > precision) {
        const refined = BsplineSurfaceExtrema.refinePointToLinearExtrusionFromSeed(surface, point, uv, { precision })
        if (refined) {
            const refinedDistance = pointDistance(point, ExtrusionIsoProjection.evaluateProjectionPoint(surface, refined))
            if (refinedDistance < distance) {
                uv = refined
                distance = refinedDistance
            }
        }
        let local = false
        if (distance < 10 * precision && (!spline || hasContinuousFirstDerivative(surface.basisCurve))) {
            const basisState = spline ? evaluateBsplineExtrusionAdaptorDerivativeState(surface, uv, 1) : null
            const [basisPoint, tangent] = basisState
                ? [basisState.point, basisState.tangentU]
                : evaluateEllipseDerivatives(surface.basisCurve, uv[0])
            const direction = surface.extrusionVector
            const normal = [
                tangent[1] * direction[2] - tangent[2] * direction[1],
                tangent[2] * direction[0] - tangent[0] * direction[2],
                tangent[0] * direction[1] - tangent[1] * direction[0]
            ]
            const residual = point.map(
                (value, axis) => value - (basisState ? basisPoint[axis] : basisPoint[axis] + uv[1] * direction[axis])
            )
            const squared = normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]
            const dot = residual[0] * normal[0] + residual[1] * normal[1] + residual[2] * normal[2]
            // Point projection's possible-local test uses this squared normal
            // gate and linear tolerance, independently of projection precision.
            if (squared > 1e-10) {
                const tangentDistance =
                    residual[0] * residual[0] + residual[1] * residual[1] + residual[2] * residual[2] - (dot * dot) / squared
                local = tangentDistance < 1e-7 * 1e-7
            }
        }
        if (!local) {
            const iso = ExtrusionIsoProjection.refineFromIsoCurves(surface, point, uv, precision)
            if (iso.distance < distance) {
                uv = iso.uv
                distance = iso.distance
            }
        }
    }
    return { uv, distance }
}

/**
 * Computes 3D distance without changing its sum-of-squares order.
 * @param {number[]} first First sequence in the calculation.
 * @param {number[]} second Second sequence in the calculation.
 * @returns {number} Euclidean distance between the two XYZ points.
 */
function pointDistance(first, second) {
    const x = first[0] - second[0],
        y = first[1] - second[1],
        z = first[2] - second[2]
    return Math.sqrt(x * x + y * y + z * z)
}

/**
 * B-spline curve continuity uses the largest interior knot multiplicity.
 * @param {object} curve Curve descriptor with the parameterization used by this operation with `domain`, `knotVector`, `degree`.
 * @returns {boolean} Whether the input meets the continuous first derivative condition.
 */
function hasContinuousFirstDerivative(curve) {
    const [first, last] = curve.domain
    let previous = NaN
    let multiplicity = 0
    for (const knot of curve.knotVector) {
        multiplicity = knot === previous ? multiplicity + 1 : 1
        previous = knot
        if (knot > first && knot < last && multiplicity >= curve.degree) {
            return false
        }
    }
    return true
}
