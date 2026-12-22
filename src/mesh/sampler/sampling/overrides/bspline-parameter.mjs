import { PlanarEdgeAmplification } from '../../planar/edge-amplification.mjs'
import { BsplineSampleParameters } from '../../bspline/sample-parameters.mjs'
import { PlanarGeometry } from '../../planar/geometry-utils.mjs'

/**
 * Reads the same oriented retained parameters as the shared edge-point override.
 * Mesh repair amplification takes precedence over the earlier polygon, as in resolveEdgePointOverride.
 * @param {object} edge Source B-spline edge.
 * @param {object} settings Meshing settings with shared edge overrides.
 * @param {number[][]} points Oriented points returned by resolveEdgePointOverride.
 * @returns {(number|null)[]} Authoritative per-point parameters, allowing fallback only where unknown.
 */
export function resolveBsplineEdgeParameterOverride(edge, settings, points) {
    const amplification = PlanarEdgeAmplification.resolveSharedEdgeAmplification(edge, settings)
    if (amplification?.parameters?.length === points.length) {
        return edge.curveMatchesEdgeOrientation === false ? amplification.parameters.slice().reverse() : amplification.parameters.slice()
    }
    const override = settings?.edgePointOverrides?.get(edge.id)
    if (override?.parameters?.length === points.length && override.parameters.every(Number.isFinite)) {
        if (PlanarGeometry.pointsEqual(override.start, edge.start) && PlanarGeometry.pointsEqual(override.end, edge.end)) {
            return override.parameters.slice()
        }
        if (PlanarGeometry.pointsEqual(override.start, edge.end) && PlanarGeometry.pointsEqual(override.end, edge.start)) {
            return override.parameters.slice().reverse()
        }
    }
    return points.map((point) => BsplineSampleParameters.getRetainedParameter(point, edge.curve))
}
