import { RetainedOwnerPcurve } from '../../../brep/pcurves/retained-owner-pcurve.mjs'
import { EllipseSampleParameters } from '../sampling/ellipse-sample-parameters.mjs'
import { AnalyticGeometry } from '../../../brep/surfaces/analytic/core.mjs'
import { RuledEdgeSampling } from '../ruled-surfaces/boundaries/edge-point-sampling.mjs'
import { CircleSampleParameters } from '../sampling/circular-sample-parameters.mjs'
import { AnalyticPcurveInterpolation } from '../bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { resolvePeriodicAnalyticEdgeDomain } from '../periodic/analytic-edge-domain.mjs'

/**
 * Evaluates an analytic extrusion pcurve at the shared 3D polygon's retained parameters.
 * @param {object} edge Circle or ellipse boundary occurrence.
 * @param {object} surface Hosting extrusion.
 * @param {object} settings Meshing and projection settings.
 * @param {object} [options={}] Endpoint projection-cache seeds and optional transfer-only endpoint sampling.
 * @returns {object[]} Parameterized source-unit samples, or an empty list when unsupported.
 */
export function sampleAnalyticExtrusionEdge(edge, surface, settings, options = {}) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    if (!['circle', 'ellipse'].includes(curve?.type)) {
        return []
    }
    const domain = resolvePeriodicAnalyticEdgeDomain(edge, curve, settings)
    let pcurve = domain ? RetainedOwnerPcurve.resolveOwnerPcurve(edge, settings, surface) : null
    if (domain && !pcurve) {
        pcurve = AnalyticPcurveInterpolation.buildInterpolatedAnalyticPcurve(curve, surface, ...domain, {
            ...settings,
            ...options,
            modelPrecision: settings.repairPrecision ?? settings.modelPrecision,
            endpointProjectionSeeds:
                edge.curveMatchesEdgeOrientation === false ? options.endpointProjectionSeeds?.toReversed() : options.endpointProjectionSeeds
        })
    }
    if (options.endpointsOnly) {
        if (!domain || !pcurve) {
            return []
        }
        const parameters = edge.curveMatchesEdgeOrientation === false ? domain.toReversed() : domain
        return parameters.map((parameter, index) => ({
            position: index ? edge.end : edge.start,
            parameter,
            pcurve,
            uv: ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
        }))
    }
    return RuledEdgeSampling.sampleEdgePoints(edge, surface, settings).map((position) => {
        const parameter = curve.type === 'ellipse'
            ? EllipseSampleParameters.getRetainedParameter(position, curve) : CircleSampleParameters.getRetainedParameter(position, curve)
        return {
            position, parameter, pcurve,
            uv: pcurve && parameter !== null ? ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter)
                : AnalyticGeometry.projectToSurface(surface, position)
        }
    })
}
