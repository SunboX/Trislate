import { PeriodicRuledFrontier } from '../ruled-surfaces/boundaries/periodic-cylinder-wire-frontier.mjs'

/**
 * Samples a cylinder or cone whose wires go around the axis without a stored seam.
 *
 * Missing seam repair and shell assembly insert the seam while retaining the physical
 * pcurve coefficients and curve polygons. Reconstructing the seam-opened polygon from XYZ would change
 * ULP-level Delaunay ties and discard mesh repair's endpoint ownership.
 *
 * @param {object} face Face descriptor with two or more bounds.
 * @param {object} surface Cylinder or cone descriptor.
 * @param {{linearDeflection: number, angularDeflection: number}} settings Meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Frontier sample, or an empty sample without such wires.
 */
export function sampleFullRailPeriodicCompoundClassifier(face, surface, settings) {
    return surface?.type === 'cylinder'
        ? PeriodicRuledFrontier.samplePeriodicCylinderWireFrontier(face, surface, settings)
        : PeriodicRuledFrontier.samplePeriodicConicalWireFrontier(face, surface, settings)
}
