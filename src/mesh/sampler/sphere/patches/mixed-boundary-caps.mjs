import { PlanarGeometry } from '../../planar/geometry-utils.mjs'
import { buildMixedSphericalTrimBoundary, sampleMixedSphericalTrim } from './mixed-trim.mjs'
import { buildPeriodicSphericalWire } from './periodic-wire.mjs'

/**
 * Samples a mixed spherical trim with the classifier or its missing periodic seam.
 *
 * Wire validation requests a pole seam only when the oriented pcurve deltas span
 * one full period within ten percent. Closed mixed wires use the ordinary sphere range
 * splitter independently of how their topological edges are represented.
 * @param {object} face Face descriptor.
 * @param {object} surface Spherical surface descriptor.
 * @param {object} settings Meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Sample or empty result.
 */
export function sampleMixedBoundarySphericalCapPatch(face, surface, settings) {
    const boundary = buildMixedSphericalTrimBoundary(face, surface, settings)
    if (boundary.length < 3) {
        return PlanarGeometry.createEmptySample()
    }
    const period = Math.PI * 2
    if (Math.abs(Math.abs(boundary.wireUDelta) - period) < 0.1 * period) {
        const periodicBoundary = buildPeriodicSphericalWire(face, surface, settings, boundary.projectedChains)
        return periodicBoundary.length ? sampleMixedSphericalTrim(face, surface, settings, periodicBoundary) : PlanarGeometry.createEmptySample()
    }
    return sampleMixedSphericalTrim(face, surface, settings, boundary)
}
