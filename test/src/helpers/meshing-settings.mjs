import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { MeshingBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import { LengthUnitUtils } from '../../../src/mesh/settings/length-unit-utils.mjs'

/**
 * Resolves the meshing settings of a set of unplaced faces, as if they were one free shape of the import.
 *
 * The importer passes placed occurrence bounds to {@link SurfaceSampler.buildMeshingSettingsForBoundingBox}.
 * Tests that sample individual faces derive the same inputs from the faces themselves.
 *
 * @param {object[]} faces Topology faces used by the meshing scope.
 * @param {object|null} [params=null] Import meshing parameters.
 * @param {object|null} [lengthUnit=null] Source document length unit.
 * @param {object|null} [options=null] Overrides and caller-scoped caches passed through to the settings.
 * @returns {object} Ordered meshing settings.
 */
export function buildMeshingSettings(faces, params = null, lengthUnit = null, options = null) {
    const workingScale = LengthUnitUtils.transferUnitScale(lengthUnit, params?.linearUnit)
    const scope = {
        ...options,
        pcurveBoundingFaces: options?.pcurveBoundingFaces ?? faces,
        workingLengthScale: options?.workingLengthScale ?? workingScale,
        modelPrecision: options?.modelPrecision ?? SurfaceSampler.resolveModelPrecisionInDocumentUnits(lengthUnit, workingScale)
    }
    const { box, gap } = MeshingBounds.resolveFacesBoxAndGap(faces, scope)
    const workingBoundingBox =
        scope.workingBoundingBox ?? WorkingSurfaceBounds.resolveBounds(faces, workingScale, undefined, scope)
    return SurfaceSampler.buildMeshingSettingsForBoundingBox(faces, params, lengthUnit, box, gap, { ...scope, workingBoundingBox })
}
