import { TorusRangeReplay } from './trimmed-faces/periodic-latitude-band.mjs'
import { createUvNodeRegistry } from '../triangulation/mutable-triangle-edge-index.mjs'

/**
 * Registers toroidal frontier nodes in surface parameter subdivision's scaled UV basis.
 * Meshing registers pcurve coordinates rather than topological vertex IDs:
 * the two endpoints of a periodic seam share XYZ but have distinct UV nodes.
 * @param {object} surface Toroidal support in document coordinates.
 * @param {number[][]} classifierUvs Retained classifier parameters.
 * @param {object} settings Meshing settings and working units.
 * @returns {{register: Function}|null} Cell-filter registry, or an invalid range.
 */
export function createToroidalNodeRegistry(surface, classifierUvs, settings) {
    const geometry = TorusRangeReplay.buildRangeScale(
        classifierUvs.map((uv) => ({ uv })),
        surface,
        settings
    )
    if (!geometry) {
        return null
    }
    const scale = Number(settings.lengthUnitScale) || 1
    const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const radii = [(surface.majorRadius + surface.minorRadius) * scale, surface.minorRadius * scale]
    // Surface evaluator's torus resolutions, followed by
    // Parameter tolerance calculation and the node registry cells.
    const tolerances = radii.map((radius, axis) => {
        const ratio = radius > 1e-7 ? faceTolerance / (2 * radius) : 0
        const resolution = ratio <= 1 ? 2 * Math.asin(ratio) : 2 * Math.PI
        const range = axis === 0 ? geometry.rangeU : geometry.rangeV
        return Math.max(Math.min(1e-5, resolution * 1.1), 1e-7 * (range[1] - range[0]))
    })
    const registry = createUvNodeRegistry(tolerances[0] / geometry.deltaU, tolerances[1] / geometry.deltaV, {
        cellSizeU: (14 * tolerances[0]) / geometry.deltaU,
        cellSizeV: (14 * tolerances[1]) / geometry.deltaV
    })
    return {
        /**
         * Registers one stored pcurve coordinate after the range transformation.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {number} Value.
         */
        register(uv) {
            return registry.register([(uv[0] - geometry.rangeU[0]) / geometry.deltaU, (uv[1] - geometry.rangeV[0]) / geometry.deltaV])
        }
    }
}
