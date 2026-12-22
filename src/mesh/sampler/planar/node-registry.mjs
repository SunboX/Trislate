import { createUvNodeRegistry } from '../triangulation/uv-node-registry.mjs'

/**
 * Creates the plane frontier registry in the scaled UV basis for node insertion.
 * Surface parameter subdivision computes tolerance from the stored face tolerance and the
 * full classifier range before mesh generation registers any boundary point.
 * @param {object|null} rangeScale Planar classifier range and sampled metric.
 * @param {object} [settings={}] Working-unit settings and optional stored face tolerance.
 * @returns {{register: function(number[]): number, replaySquaredTolerance: number}} Registry accepting planar pcurve UVs.
 */
export function createPlanarNodeRegistry(rangeScale, settings = {}) {
    const coordinateScale = Number(settings.lengthUnitScale) > 0 ? Number(settings.lengthUnitScale) : 1
    const rangeU = rangeScale?.rangeU ?? [0, 0]
    const rangeV = rangeScale?.rangeV ?? [0, 0]
    const deltaU = rangeScale?.gridStepU ?? rangeScale?.deltaU ?? 1
    const deltaV = rangeScale?.gridStepV ?? rangeScale?.deltaV ?? 1
    // STEP face transfer initializes the face with linear tolerance.
    // The face tolerance is independent of edge and vertex tolerance maxima.
    const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const resolution = faceTolerance * 1.1
    const toleranceU = Math.max(Math.min(1e-5, resolution), 1e-7 * (rangeU[1] - rangeU[0]) * coordinateScale)
    const toleranceV = Math.max(Math.min(1e-5, resolution), 1e-7 * (rangeV[1] - rangeV[0]) * coordinateScale)
    const scaledToleranceU = toleranceU / deltaU
    const scaledToleranceV = toleranceV / deltaV
    const registry = createUvNodeRegistry(scaledToleranceU, scaledToleranceV, {
        cellSizeU: (14 * toleranceU) / deltaU,
        cellSizeV: (14 * toleranceV) / deltaV
    })
    return {
        // Node insertion installs both scaled coordinate tolerances;
        // Delaunay insertion sums their squares for containment tests, independently
        // of the registry's axis-specific coincidence and cell-size checks.
        replaySquaredTolerance: scaledToleranceU * scaledToleranceU + scaledToleranceV * scaledToleranceV,
        /**
         * Registers one pcurve point after the plane range transformation.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {number} Value.
         */
        register(uv) {
            return registry.register([((uv[0] - rangeU[0]) * coordinateScale) / deltaU, ((uv[1] - rangeV[0]) * coordinateScale) / deltaV])
        }
    }
}
