import { CylinderClassifierFace } from '../ruled-surfaces/boundaries/constrained-cylinder-classifier-face.mjs'
import { WorkingUv } from '../geometry/working-uv.mjs'
import { createUvNodeRegistry } from '../triangulation/uv-node-registry.mjs'
import { MeshingFailure } from '../triangulation/mesh-failure.mjs'

/**
 * Creates the cylinder frontier registry in mesh node insertion's scaled UV basis.
 * Parameter tolerance calculation uses the face tolerance, surface resolution,
 * and parameter span before mesh generation registers any frontier point.
 * @param {object} surface Cylindrical support surface in document coordinates.
 * @param {number[][]} classifierUvs Classifier wire samples.
 * @param {object} settings Meshing settings.
 * @param {object} [scale] Already computed range and tolerances for this face.
 * @returns {{register: function(number[]): number}} Registry accepting document-space UVs.
 */
export function createOrderedCylinderNodeRegistry(
    surface,
    classifierUvs,
    settings = {},
    scale = CylinderClassifierFace.buildCylinderRangeScale(classifierUvs, surface, settings)
) {
    // A finite zero-width UV range has no two-dimensional mesh domain. The solver
    // rejects that face while retaining the other faces of the transferred shape.
    if (scale.rangeU[0] === scale.rangeU[1] || scale.computedVRange === 0 ||
        (Number.isFinite(scale.deltaU) && scale.deltaU <= 0) || (Number.isFinite(scale.deltaV) && scale.deltaV <= 0)) {
        throw new MeshingFailure('Degenerate cylindrical parameter range')
    }
    // STEP face transfer constructs the analytic face with linear tolerance.
    // A supplied face tolerance is already expressed in the working length unit.
    const faceTolerance = Number(settings?.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const radius = surface.radius * scale.sourceScaleV
    const resolutionRatio = radius > 1e-7 ? faceTolerance / (2 * radius) : 0
    const resolutionU = resolutionRatio <= 1 ? 2 * Math.asin(resolutionRatio) : 2 * Math.PI
    const toleranceU = Math.max(Math.min(1e-5, resolutionU * 1.1), 1e-7 * (scale.rangeU[1] - scale.rangeU[0]))
    const toleranceV = Math.max(Math.min(1e-5, faceTolerance * 1.1), 1e-7 * scale.computedVRange)
    const registry = createUvNodeRegistry(toleranceU / scale.deltaU, toleranceV / scale.deltaV, {
        // Node insertion multiplies the unscaled tolerance before range division.
        cellSizeU: (14 * toleranceU) / scale.deltaU,
        cellSizeV: (14 * toleranceV) / scale.deltaV
    })
    return {
        /**
         * Registers one pcurve point after the range transformation.
         * @param {number[]} uv Point in the support surface’s UV parameter space.
         * @returns {number} Value.
         */
        register(uv) {
            const working = WorkingUv.read(uv, [1, scale.sourceScaleV]) ?? [uv[0], uv[1] * scale.sourceScaleV]
            return registry.register([
                (working[0] - scale.domainBoundsU[0]) / scale.deltaU,
                (working[1] - scale.domainBoundsV[0]) / scale.deltaV
            ])
        }
    }
}
