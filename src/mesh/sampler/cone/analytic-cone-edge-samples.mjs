import { ConeEndpointPcurve } from './generated-endpoint-pcurve.mjs'
import { StraightPcurve } from '../bspline/projected-pcurves/straight-pcurve.mjs'
import { TransferredEdgeRange } from '../../../brep/transfer/transferred-edge-parameter-range.mjs'
import { NonperiodicConicPcurve } from '../pcurves/nonperiodic-conic-owner-pcurves.mjs'
import { EllipseSampleParameters } from '../sampling/ellipse-sample-parameters.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { BsplineCurve } from '../../../brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'
import { CircularCurveParameters } from '../../../brep/curves/circular-point-parameter.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { BsplineRailSampling, resolveStoredPcurveEndpointUvs } from '../bspline/rails/sampling-core.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { buildStoredConePcurve } from './stored-pcurve.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { sampleNonperiodicConicEdgeSamples } from '../sampling/nonperiodic-conic-edge.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'

/**
 * Evaluates transferred analytic cone pcurves at the retained 3D polygon parameters.
 * Pcurve construction line fitting stores a single UV chord; reprojecting each polygon vertex
 * independently changes its slant-distance V and Delaunay ties.
 * @param {object} edge Topological edge.
 * @param {object} curve Analytic source curve.
 * @param {object} surface Supporting cone.
 * @param {number[][]} positions Shared 3D polygon in topological order.
 * @param {object} settings Transfer precision and length units.
 * @returns {object[]|null} Parameterized pcurve samples, or null for unsupported projections.
 */
export function sampleAnalyticConeEdgeSamples(edge, curve, surface, positions, settings) {
    if (surface?.type !== 'cone' || surface.sourceSurfaceOfRevolution) {
        return null
    }
    if (!['line', 'circle', 'ellipse', 'hyperbola', 'parabola'].includes(curve?.type)) {
        return null
    }
    // Pcurve construction shares the previous projected 3D curve endpoints across the
    // forward-face wire. A seed can retain a whole-period translation until
    // Periodic wire shift correction transforms the stored coefficients of the completed wire.
    const projectionSettings = {
        ...settings,
        endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface)
    }
    if (curve?.type === 'ellipse') {
        const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
        const pcurve = domain && AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve({ ...curve, domain }, surface, projectionSettings)
        if (!pcurve) {
            return null
        }
        registerGeneratedConeEndpoints(edge, surface, settings, pcurve)
        const parameters = positions.map((position, index) =>
            index === 0 || index === positions.length - 1
                ? domain[(index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? 0 : 1]
                : EllipseSampleParameters.getRetainedParameter(position, curve)
        )
        if (parameters.some((parameter) => parameter === null)) {
            return null
        }
        return positions.map((position, index) => ({
            position,
            parameter: parameters[index],
            pcurve,
            uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameters[index])
        }))
    }
    if (['hyperbola', 'parabola'].includes(curve?.type)) {
        const retained = NonperiodicConicPcurve.buildOwnerPcurve(edge, curve, surface, projectionSettings)
        if (!retained) {
            return null
        }
        const { pcurve } = retained
        registerGeneratedConeEndpoints(edge, surface, settings, pcurve)
        return sampleNonperiodicConicEdgeSamples(edge, curve, settings).map((sample, index) => {
            const parameter = sample.workingParameter
            return {
                position: positions[index] ?? sample.position,
                parameter,
                pcurve,
                uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
            }
        })
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const direction = curve.type === 'line' ? resolveTransferredLineDirection(curve, scale) : null
    /**
     * Projects a line parameter in transferred working units.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number} Value.
     */
    const lineParameter = (point) =>
        point.reduce((sum, value, axis) => sum + (value * scale - curve.origin[axis] * scale) * direction[axis], 0)
    const range = curve.type === 'circle' ? CircularRailSampling.resolveTransferredEdgeRange(edge, curve, settings) : null
    const transferredRange = TransferredEdgeRange.resolveEdgeParameterRange(edge)
    const lineRange = range
        ? null
        : (transferredRange?.map((value) => value * scale) ?? [lineParameter(edge.start), lineParameter(edge.end)])
    const domain = (range ? [range.startParameter, range.endParameter] : lineRange.map((value) => value / scale)).sort(
        (first, last) => first - last
    )
    // STEP projects line endpoints after length transfer. Preserve those arc-length
    // parameters through line fitting and pcurve evaluation instead of a source-unit round trip.
    if (lineRange) {
        projectionSettings.workingCurveDomain = lineRange.slice().sort((first, last) => first - last)
    }
    const retained = buildStoredConePcurve(edge, surface, projectionSettings, domain)
    const uvScale = [1, scale / Trigonometry.cos(surface.semiAngle)]
    const pcurve = retained
        ? {
              ...retained,
              controlPoints: retained.controlPoints.map(([u, v]) => [u, v / uvScale[1], 0]),
              workingUnitPcurve: retained,
              parameterScaleFactor: uvScale
          }
        : (ConeEndpointPcurve.buildOrderedPcurve(curve, surface, projectionSettings, domain) ??
          AnalyticPcurveInterpolation.buildInterpolatedConicalPcurve({ ...curve, domain }, surface, projectionSettings))
    if (!pcurve) {
        return null
    }
    if (!retained) {
        registerGeneratedConeEndpoints(edge, surface, settings, pcurve)
    }
    return positions.map((position, index) => {
        let parameter
        if (range) {
            parameter = CircleSampleParameters.getRetainedParameter(position, curve) ?? CircularCurveParameters.projectPointParameter(curve, position)
            parameter += Math.PI * 2 * Math.round(((domain[0] + domain[1]) / 2 - parameter) / (Math.PI * 2))
            if (PlanarGeometry.pointsEqual(edge.start, edge.end) && (index === 0 || index === positions.length - 1)) {
                parameter = domain[(index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? 0 : 1]
            }
        } else {
            // Trimmed curve retains its numeric bounds independently of the
            // endpoint XYZ. Reprojecting a transformed endpoint changes the last
            // source parameter and the projected chord's tiny transverse slope.
            const endpointParameter = index === 0 ? lineRange[0] : index === positions.length - 1 ? lineRange[1] : null
            parameter = endpointParameter ?? lineParameter(position)
        }
        const workingPcurve = pcurve.workingUnitPcurve ?? pcurve
        const workingUv =
            workingPcurve.type === 'line'
                ? StraightPcurve.evaluateSurfaceCurve(workingPcurve, parameter)
                : BsplineCurve.evaluatePoint(workingPcurve, parameter).slice(0, 2)
        const uvScale = pcurve.parameterScaleFactor ?? [1, 1]
        const uv = WorkingUv.retain(
            workingUv.map((value, axis) => value / uvScale[axis]),
            workingUv,
            uvScale
        )
        return {
            position,
            parameter,
            pcurve,
            uv
        }
    })
}

/**
 * Publishes the generated curve's working-unit projection endpoints before periodic wire shift correction translates it.
 * @param {object} edge Topological edge occurrence, including its retained orientation and curve.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence.
 * @param {object} pcurve Curve descriptor in the owning surface’s UV coordinates with `workingUnitPcurve`.
 * @returns {void} Updates the supplied settings.
 */
function registerGeneratedConeEndpoints(edge, surface, settings, pcurve) {
    const endpoints = resolveStoredPcurveEndpointUvs(pcurve.workingUnitPcurve ?? pcurve)
    BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, endpoints, surface)
}
