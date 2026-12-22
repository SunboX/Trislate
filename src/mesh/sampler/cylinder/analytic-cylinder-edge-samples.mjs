import { CylinderStoredPcurve } from './stored-pcurve.mjs'
import { CylinderEndpointPcurve } from './generated-endpoint-pcurve.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'
import { CircularCurveParameters } from '../../../brep/curves/circular-point-parameter.mjs'
import { BsplineRailSampling } from '../bspline/rails/sampling-core.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { resolveTransferredLineDirection } from '../../../brep/transfer/line-direction.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { resolveCylinderPcurveDomain } from './pcurve-domain.mjs'

/**
 * Evaluates the accepted cylinder pcurve at authoritative retained analytic parameters.
 * @param {object} edge Analytic topological edge.
 * @param {object} curve Source curve descriptor.
 * @param {object} surface Supporting cylinder.
 * @param {number[][]} positions Retained edge samples in topological order.
 * @param {object} settings Transfer precision and units.
 * @param {object|null} [physicalPcurve=null] 2D curve already published on this physical occurrence.
 * @returns {object[]|null} Parameterized stored pcurve samples, or null when the fit rejects a straight pcurve.
 */
export function sampleGeneratedCylinderEndpointPcurveSamples(edge, curve, surface, positions, settings, physicalPcurve = null) {
    if (surface?.type !== 'cylinder' || !['circle', 'line'].includes(curve?.type)) {
        return null
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings?.lengthUnitScale) || 1)
    const direction = curve.type === 'line' ? resolveTransferredLineDirection(curve, scale) : null
    /**
     * Projects a line point without a lossy document-unit parameter round trip.
     * @param {number[]} point Point used for this evaluation or geometric test.
     * @returns {number} Value.
     */
    const lineWorkingParameter = (point) =>
        point.reduce((sum, value, axis) => sum + (value * scale - curve.origin[axis] * scale) * direction[axis], 0)
    const { domain, lineWorkingRange, workingCurveDomain } = resolveCylinderPcurveDomain(edge, curve, settings)
    let pcurve = physicalPcurve
    if (!pcurve) {
        const retained = CylinderStoredPcurve.buildStoredCylinderPcurve(edge, surface, { ...settings, workingCurveDomain }, domain)
        // Edge range alignment can preserve the basis knots while the edge adaptor retains a
        // slightly shorter interval. Boundary evaluation uses the adaptor interval.
        const projectionSettings = {
            ...settings,
            workingCurveDomain,
            endpointProjectionSeeds: BsplineRailSampling.resolveStoredPcurveProjectionEndpointSeeds(edge, settings, surface),
            endpointProjectionCache: BsplineRailSampling.resolveStoredPcurveProjectionEndpointCache(edge, settings, surface)
        }
        pcurve = retained
            ? CylinderStoredPcurve.exposePcurve(retained, scale, workingCurveDomain ?? domain, edge.composedCylinderPcurve)
            : (CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, projectionSettings) ??
              (curve.type === 'line'
                  ? AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve({ ...curve, domain }, surface, projectionSettings)
                  : null))
        if (!pcurve) {
            return null
        }
        const probes = pcurve.endpointLineProjectionState?.probes
        if (probes) {
            BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(edge, settings, [probes[0], probes[3]], surface)
        } else if (!retained && curve.type === 'line') {
            // Pcurve fitting fills the same endpoint cache after boundary-iso projection
            // and cubic interpolation when the preliminary line fitting chord was rejected.
            BsplineRailSampling.registerStoredPcurveProjectionEndpointUvs(
                edge,
                settings,
                workingCurveDomain.map((parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)),
                surface
            )
        }
    }
    return positions.map((point, index) => {
        let parameter
        if (curve.type === 'circle') {
            parameter = CircleSampleParameters.getRetainedParameter(point, curve) ?? CircularCurveParameters.projectPointParameter(curve, point)
            // Periodic parameter adjustment retains both endpoints at an exact half-period tie.
            // Rounding the turn unconditionally moves a valid first parameter
            // to the opposite endpoint on an almost-closed circular edge.
            const difference = parameter - (domain[0] + domain[1]) / 2
            if (Math.abs(difference) > Math.PI) {
                parameter += (difference > 0 ? -1 : 1) * Math.PI * 2 * Math.floor(Math.abs(difference) / (Math.PI * 2) + 0.5)
            }
            if (PlanarGeometry.pointsEqual(edge.start, edge.end) && (index === 0 || index === positions.length - 1)) {
                // Identical closed-edge XYZ endpoints represent different surface parameters.
                parameter = domain[(index === 0) !== (edge.curveMatchesEdgeOrientation === false) ? 0 : 1]
            }
        } else {
            parameter = index === 0 || index === positions.length - 1 ? lineWorkingRange[index === 0 ? 0 : 1] : lineWorkingParameter(point)
        }
        return {
            parameter,
            pcurve,
            uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
        }
    })
}
