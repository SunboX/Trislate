import { ConeRange } from '../bands/conical/cone-range.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { Trigonometry } from '../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { createUvNodeRegistry } from '../triangulation/uv-node-registry.mjs'
import { LengthUnitUtils } from '../../settings/length-unit-utils.mjs'
import { adjustSurfaceRange } from '../geometry/surface-range-adjustment.mjs'

/**
 * Creates the cone frontier registry used by mesh generation for every edge pcurve.
 *
 * A translated composite wire has no source vertex IDs. The UV registry still merges
 * its coincident endpoints through vertex proximity test in the scaled UV basis, using
 * Parameter tolerance calculation and surface evaluator resolutions.
 * @param {object} surface Cone descriptor in document coordinates.
 * @param {number[][]} classifierUvs Healed pcurves in axial document UVs.
 * @param {object} settings Working-unit and occurrence settings.
 * @returns {{register:function(number[]):number}|null} Face-wide node registry, or null for an invalid range.
 */
export function createConicalNodeRegistry(surface, classifierUvs, settings) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const cosine = Trigonometry.cos(surface.semiAngle)
    /**
     * Restores transferred slant-distance pcurve coordinates.
     * @param {number[]} uv Point in the support surface’s UV parameter space.
     * @returns {number[]} Value produced by the current operation.
     */
    const workingUv = (uv) => WorkingUv.read(uv, [1, scale / cosine]) ?? [uv[0], (uv[1] * scale) / cosine]
    const workingUvs = classifierUvs.map(workingUv)
    const rangeU = [Math.min(...workingUvs.map(([u]) => u)), Math.max(...workingUvs.map(([u]) => u))]
    const rangeV = [Math.min(...workingUvs.map(([, v]) => v)), Math.max(...workingUvs.map(([, v]) => v))]
    adjustSurfaceRange(rangeU, surface.uDomain ?? [0, Math.PI * 2], !surface.rectangularTrimmed)
    if (surface.rectangularTrimmed) {
        adjustSurfaceRange(rangeV, surface.vDomain.map((value) => value * scale / cosine), false)
    }
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const geometry = ConeRange.geometryScale(workingSurface, rangeU, rangeV, {
        supportTransform:
            settings.workingSurfaceTransform ??
            settings.supportTransform?.map((row, axis) =>
                axis < 3 ? row.map((value, column) => (column === 3 ? value * scale : value)) : row.slice()
            )
    })
    // Parameter range adjustment rejects a support direction whose
    // measured length does not exceed parameter tolerance, before allocating
    // any frontier nodes. One such face must not abort the entire STEP import.
    if (!(geometry.lengthU > 1e-9 && geometry.lengthV > 1e-9)) {
        return null
    }
    const tolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const supportRangeV = surface.rectangularTrimmed ? surface.vDomain?.map((value) => (value * scale) / cosine) : null
    const radius = Math.max(...(supportRangeV ?? rangeV).map((v) => Math.abs(workingSurface.radius + v * Trigonometry.sin(surface.semiAngle))))
    // Compute the angular resolution from
    // the natural bounds of the surface, before classifier trimming.
    // An unbounded cone has no finite reference radius for this conversion,
    // so use the default angular conversion factor of 0.01.
    const resolutionU = !supportRangeV || supportRangeV[1] - supportRangeV[0] > 1e10
        ? tolerance * 0.01
        : radius > 1e-7 ? tolerance / radius : 0
    const toleranceU = Math.max(Math.min(1e-5, resolutionU * 1.1), 1e-7 * (rangeU[1] - rangeU[0]))
    const toleranceV = Math.max(Math.min(1e-5, tolerance * 1.1), 1e-7 * (rangeV[1] - rangeV[0]))
    const registry = createUvNodeRegistry(toleranceU / geometry.deltaU, toleranceV / geometry.deltaV, {
        cellSizeU: (14 * toleranceU) / geometry.deltaU,
        cellSizeV: (14 * toleranceV) / geometry.deltaV
    })
    return {
        /**
         * Registers one physical edge sample in the predicate basis.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {number} Value.
         */
        register(uv) {
            const [u, v] = workingUv(uv)
            return registry.register([(u - rangeU[0]) / geometry.deltaU, (v - rangeV[0]) / geometry.deltaV])
        }
    }
}
