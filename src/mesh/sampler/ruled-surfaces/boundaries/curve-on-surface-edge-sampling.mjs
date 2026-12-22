import { StraightPcurve } from '../../bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineSampleParameters } from '../../bspline/sample-parameters.mjs'
import { WorkingPoint } from '../../geometry/working-point.mjs'
import { BsplineCurve } from '../../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { EdgeSamplingSettings } from '../../sampling/edge-settings.mjs'
import { AnalyticPcurveProjection } from '../../pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { TangentialDeflection } from '../../bspline/rails/tangential-deflection.mjs'
import { resolveTransferredLineDirection } from '../../../../brep/transfer/line-direction.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'

/**
 * Splits a straight 3D edge through its retained B-spline-surface pcurve.
 *
 * Curve tessellation starts 3D line with two parameters. Segment refinement evaluates
 * the stored pcurve at those parameters and averages its UV endpoints; it never
 * independently reprojects the 3D vertices or constructs a chord across branches.
 * @param {object} edge Topological line edge.
 * @param {object|null} curve Source-unit line descriptor.
 * @param {object} surface B-spline support in source units.
 * @param {object} settings Transfer precision and meshing settings.
 * @param {{pcurve?: object}} [options={}] Retained wire-scoped pcurve, when available.
 * @returns {number[][]} Shared line polygon in topological orientation.
 */
export function sampleLineCurveOnSurfaceEdgePoints(edge, curve, surface, settings, options = {}) {
    if (curve?.type !== 'line') {
        return []
    }
    const pcurve =
        options.pcurve ??
        AnalyticPcurveProjection.sampleAnalyticCurveOnBsplineSurfaceEdgeSamples(edge, surface, settings, [edge.start, edge.end])[0]?.pcurve
    if (!pcurve?.domain || !pcurve.domain.every(Number.isFinite)) {
        return [edge.start, edge.end]
    }
    const edgeSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    const parameters = TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d(pcurve.domain, curve, surface, edgeSettings, {
        evaluation: {
            pcurve,
            /**
             * Evaluates UV.
             * @param {number} parameter Parameter on the input curve, in its own parameterization.
             * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
             */
            evaluateUv: (parameter) =>
                pcurve.type === 'line'
                    ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                    : BsplineCurve.evaluatePoint(pcurve, parameter).slice(0, 2)
        }
    })
    if (edge.curveMatchesEdgeOrientation === false) {
        parameters.reverse()
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const direction = resolveTransferredLineDirection(curve, scale)
    const origin = curve.origin.map((value) => value * scale)
    return parameters.map((parameter, index) => {
        const workingPoint = origin.map((value, axis) => value + parameter * direction[axis])
        const point =
            index === 0
                ? edge.start
                : index === parameters.length - 1
                  ? edge.end
                  : WorkingPoint.retain(
                        workingPoint.map((value) => value / scale),
                        workingPoint,
                        scale
                    )
        // Keep curve tessellation's parameter through later pcurve consumers.
        // Reprojecting even an exact line polygon rounds its midpoint again.
        return BsplineSampleParameters.retainParameter(point, edge.curve, parameter)
    })
}
