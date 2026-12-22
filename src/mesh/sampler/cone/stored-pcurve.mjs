import { LiftedRuledPcurve } from '../../../brep/pcurves/lifted-ruled-pcurve-projection.mjs'
import { StoredPcurveGeometry } from '../pcurves/stored/geometry.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { PcurveCache } from '../bspline/projected-pcurves/cache/pcurve.mjs'
import { CurveGeometry } from '../../../brep/surfaces/analytic/vector-utils.mjs'
import { trimMatchingDomainPcurve } from '../pcurves/matching-domains.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'

/**
 * Retains a supplied cone pcurve using edge projection and curve range alignment.
 * @param {object} edge Topological edge and supplied STEP pcurve.
 * @param {object} surface Cone in document units.
 * @param {object} settings Transfer precision, units and plane-angle scale.
 * @param {number[]} domain Increasing transferred source-curve range in document parameters.
 * @returns {object|null} B-spline in working slant coordinates, or null when transfer discards it.
 */
export function buildStoredConePcurve(edge, surface, settings, domain) {
    const raw = StoredPcurveGeometry.describePcurve2d(edge?.pcurve?.curve)
    const source = AnalyticGeometry.describeCurve(edge?.curve)
    if (surface?.type !== 'cone' || !raw || !['line', 'bspline_curve'].includes(raw.type) || !['line', 'circle'].includes(source?.type)) {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const angleScale = Number(settings.computedPlaneAngleUnitScale) || Number(edge.pcurve.curve.planeAngleUnitScale) || 1
    const slantScale = scale / Trigonometry.cos(surface.semiAngle)
    /**
     * Computes transform for stored pcurve.
     * @param {[number, number]} uv Working-space pcurve point before conversion to the exposed support parameters.
     * @returns {[number, number, number]} Scaled U and V with a zero third coordinate for the 2D curve evaluator.
     */
    const transform = ([u, v]) => [u * angleScale, v * slantScale, 0]
    const curve =
        raw.type === 'bspline_curve'
            ? { ...raw, controlPoints: raw.controlPoints.map(transform) }
            : {
                  type: 'bspline_curve',
                  degree: 1,
                  weights: null,
                  domain: raw.domain.slice().sort((a, b) => a - b),
                  controlPoints: raw.domain
                      .slice()
                      .sort((a, b) => a - b)
                      .map((parameter) =>
                          transform([raw.origin[0] + parameter * raw.direction[0], raw.origin[1] + parameter * raw.direction[1]])
                      ),
                  knotVector: raw.domain
                      .slice()
                      .sort((a, b) => a - b)
                      .flatMap((parameter) => [parameter, parameter])
              }
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const workingSource = {
        ...source,
        origin: source.origin.map((value) => value * scale),
        ...(source.type === 'line'
            ? { direction: resolveTransferredLineDirection(source, scale) }
            : { radius: source.radius * scale })
    }
    const workingDomain =
        source.type === 'line' && Array.isArray(settings.workingCurveDomain)
            ? settings.workingCurveDomain
            : domain.map((parameter) => (source.type === 'line' ? parameter * scale : parameter))
    const targets = workingDomain.map((parameter) => CurveGeometry.evaluatePoint(workingSource, parameter))
    const precision = (Number(settings.modelPrecision) || 1e-7 / scale) * scale
    const projections = PcurveCache.resolveRuledPcurveProjections(source, curve, workingSurface, targets, precision, () =>
        LiftedRuledPcurve.projectEndpoints(curve, workingSurface, targets, precision, source)
    )
    if (projections.some((projection) => !projection || projection.distance > precision * precision)) {
        return null
    }
    const limits = projections.map((projection) => projection.parameter).sort((a, b) => a - b)
    if (limits[1] - limits[0] < 1e-9) {
        return null
    }
    const ends = limits.map((parameter) => BsplineCurve.evaluatePoint(curve, parameter))
    // Pcurve validation discards multi-periodic input with exactly
    // this 8/6 surface-span comparison before shared parameterization or mesh preparation.
    if (Math.abs(ends[1][0] - ends[0][0]) / 8 > (Math.PI * 2) / 6) {
        return null
    }
    // Sort the projected parameters before checking the 3D curve's
    // endpoint correspondence. A reversed non-closed B-spline must be discarded.
    if (
        limits.some((parameter, index) => {
            const point = LiftedRuledPcurve.evaluateSurfaceCurve(curve, workingSurface, parameter, 0).point
            const delta = point.map((value, axis) => value - targets[index][axis])
            return Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) > precision
        })
    ) {
        return null
    }
    return trimMatchingDomainPcurve(curve, limits, workingDomain)
}
