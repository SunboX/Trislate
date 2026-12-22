import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'

/**
 * Builds the face-local pcurve sampling settings used by planar B-spline classifiers.
 *
 * The mesher tessellates the topological edge with the placed occurrence's edge budget, then evaluates
 * the current face's pcurve without importing another owner's edge overrides.
 *
 * @param {{linearDeflection?: number, minimumCurveLength?: number}} settings Meshing settings.
 * @returns {object} Settings for planar classifier pcurve sampling.
 */
export function buildPlanarBsplinePcurveSamplingSettings(settings) {
    const edgeSamplingSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
    return {
        ...edgeSamplingSettings,
        edgePointOverrides: new Map(),
        edgeOwnerSamplingInputs: new Map()
    }
}
