import { BsplineSurfaceResolution } from './grids/surface-resolution.mjs'
import { BsplineRangeScale } from './refinement/range-scale.mjs'
import { createUvNodeRegistry } from '../triangulation/uv-node-registry.mjs'

/** Creates the B-spline node registry in the range and resolves its coordinate context. */
export class BsplineNodeRegistry {
    /**
     * Creates the face-wide NURBS frontier registry in normalized UV coordinates.
     * Surface parameter subdivision measures every classifier wire before mesh generation registers
     * pcurve samples. Its tolerance uses the stored face tolerance, not incident vertex
     * or edge maxima; those independently raise the face's deflection threshold.
     * @param {object} surface Source-unit B-spline support.
     * @param {number[][]} classifierUvs All healed classifier wires before UV-node merging.
     * @param {object} [settings={}] Working-unit and occurrence settings.
     * @returns {{register: function(number[]): number}|null} Node allocator, or invalid surface range.
     */
    static createNodeRegistry(surface, classifierUvs, settings = {}) {
        const context = BsplineNodeRegistry.resolveRangeContext(surface, classifierUvs, settings)
        return context && BsplineNodeRegistry.createNodeRegistryFromRange(context)
    }

    /**
     * Allocates a face-wide vertex index using the adjusted range that also
     * supplies classification and deflection control on this face.
     * @param {{range: object, tolerances: number[]}} context Adjusted range.
     * @returns {{register: function(number[]): number}} UV vertex registry.
     */
    static createNodeRegistryFromRange(context) {
        const { range, tolerances } = context
        const ranges = [range.rangeU, range.rangeV]
        const deltas = [range.gridStepU, range.gridStepV]
        // Multiply before dividing by the range delta to preserve rounding.
        const registry = createUvNodeRegistry(tolerances[0] / deltas[0], tolerances[1] / deltas[1], {
            cellSizeU: (14 * tolerances[0]) / deltas[0],
            cellSizeV: (14 * tolerances[1]) / deltas[1]
        })
        return {
            /**
             * Retains the first node's UV and XYZ coordinates when a nearby vertex matches.
             * @param {number[]} uv Point in the support surface’s UV parameter space.
             * @returns {number} Value.
             */
            register(uv) {
                return registry.register(uv.map((value, axis) => (value - ranges[axis][0]) / deltas[axis]))
            }
        }
    }

    /**
     * Resolves the shared surface parameter subdivision context for node allocation and classification.
     * @param {object} surface Source-unit B-spline support.
     * @param {number[][]} classifierUvs Oriented pcurve samples before node merging.
     * @param {object} [settings={}] Working-unit meshing settings.
     * @returns {{range: object, tolerances: number[]}|null} Adjusted range and UV tolerances.
     */
    static resolveRangeContext(surface, classifierUvs, settings = {}) {
        const range = BsplineRangeScale.buildSurfaceRangeScale(surface, classifierUvs, settings)
        if (!range) {
            return null
        }
        // Parameter range adjustment requires both measured working-space
        // lengths to exceed parameter tolerance, independently of raw UV widths.
        if (!(range.gridLengthU > 1e-9 && range.gridLengthV > 1e-9)) {
            return null
        }
        const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
        const scale = Number(settings.lengthUnitScale) > 0 ? Number(settings.lengthUnitScale) : 1
        // Compute the surface resolution before scaling the parameter range.
        // The vertex index and face classifier use the same pair of U/V tolerances.
        if (surface.type === 'bspline_surface' && scale === range.workingUnitScale) {
            return { range, tolerances: range.computedTolerances }
        }
        const workingSurface =
            scale === 1
                ? surface
                : {
                      ...surface,
                      controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale)))
                  }
        const ranges = [range.rangeU, range.rangeV]
        const tolerances = BsplineSurfaceResolution.resolveRangeTolerances(workingSurface, ranges, faceTolerance)
        return { range, tolerances }
    }
}
