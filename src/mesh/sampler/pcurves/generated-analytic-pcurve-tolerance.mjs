import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { AnalyticPcurveProjection } from './projected-analytic-curve-on-bspline-surface.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/**
 * Validates the actual generated analytic pcurve against its supporting 3D curve.
 *
 * Curve projection onto a surface may accept a straight UV chord whose deviation remains
 * below the transfer precision. Edge parameter consistency check then validates that stored
 * representation, not a newly projected nearest surface point. Edge validation uses 22
 * control spans and enlarges the largest sampled distance by 1.00001.
 *
 * @param {object} edge Analytic topological edge.
 * @param {object} surface B-spline supporting surface in document coordinates.
 * @param {object} settings STEP transfer and working-unit settings.
 * @returns {number|null} Generated pcurve tolerance in document units, or null for another path.
 */
export function resolveGeneratedAnalyticPcurveTolerance(edge, surface, settings) {
    const curve = AnalyticGeometry.describeCurve(edge?.curve)
    if (edge?.pcurve || surface?.type !== 'bspline_surface' || !['line', 'circle', 'ellipse'].includes(curve?.type)) {
        return null
    }
    const samples = AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, [edge.start, edge.end])
    const pcurve = samples[0]?.pcurve
    if (!pcurve?.domain) {
        return null
    }

    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const workingCurve = {
        ...curve,
        origin: curve.origin.map((value) => value * scale),
        ...(curve.type === 'line' ? { direction: resolveTransferredLineDirection(curve, scale) } : {}),
        ...(curve.type === 'circle' ? { radius: curve.radius * scale } : {}),
        ...(curve.type === 'ellipse' ? { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale } : {})
    }
    const workingSurface = scale === 1 ? surface : {
        ...surface,
        controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
    }
    const [first, last] = pcurve.domain
    let maximumSquaredDistance = 0
    for (let index = 0; index <= 22; index += 1) {
        const parameter = ((22 - index) * first + index * last) / 22
        const curvePoint = CurveGeometry.evaluatePoint(workingCurve, parameter)
        const uv = pcurve.type === 'line'
            ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
            : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
        const surfacePoint = AnalyticGeometry.evaluateSurface(workingSurface, uv).position
        const dx = curvePoint[0] - surfacePoint[0]
        const dy = curvePoint[1] - surfacePoint[1]
        const dz = curvePoint[2] - surfacePoint[2]
        maximumSquaredDistance = Math.max(maximumSquaredDistance, dx * dx + dy * dy + dz * dz)
    }
    const tolerance = Math.sqrt(maximumSquaredDistance) * 1.00001 / scale
    return Number.isFinite(tolerance) ? tolerance : null
}
