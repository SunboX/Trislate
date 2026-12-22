import { EdgeSamplingSettings } from '../sampling/edge-settings.mjs'
import { CircularRailSampling } from '../bands/circular-rail-parameters.mjs'

/** Derives closed-circle segment budgets from the edge and shape tolerances. */
export class ClosedCircleBudget {
    /**
     * Resolves the angular subdivision step used for closed-circle edge gates.
     *
     * @param {number} radius Circular rail radius.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number} Angular step in radians.
     * @internal
     */
    static resolveAngularStep(radius, settings) {
        const railSettings = EdgeSamplingSettings.resolveEdgeGateMeshingSettings(settings)
        const curveSettings = {
            ...railSettings,
            linearDeflection: Math.max((Number(railSettings?.linearDeflection) || 0) * 0.5, 1e-9),
            angularDeflection: Math.max((Number(railSettings?.angularDeflection) || 0) * 0.5, 1e-9)
        }
        return Math.max(CircularRailSampling.resolveArcAngularStep(Math.max(Number(radius) || 0, 1e-9), curveSettings), 1e-9)
    }

    /**
     * Resolves the curve-level count for one closed circular topological edge.
     *
     * @param {number} radius Circular rail radius.
     * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
     * @returns {number} Segment count for the closed ring.
     * @internal
     */
    static resolveSegmentCount(radius, settings) {
        const angularStep = ClosedCircleBudget.resolveAngularStep(radius, settings)
        return Math.max(3, Math.ceil((Math.PI * 2) / angularStep))
    }
}
