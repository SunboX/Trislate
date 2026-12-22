import { PlanarGeometry } from '../geometry-utils.mjs'
import { samplePlanarMultiwireFace } from './multiwire-replay.mjs'

/**
 * Triangulates a planar face with several wires.
 *
 * Mesh initialization registers every wire in one node set whatever curves
 * it contains, and face serializer exports nothing when that set cannot be triangulated. An unusable
 * wire therefore leaves the face empty instead of selecting another connectivity.
 *
 * @param {object} face Planar face with two or more bounds.
 * @param {object} surface Plane descriptor.
 * @param {object} settings Shared edge sampling and meshing settings.
 * @returns {{positions: number[][], normals: number[][], indices: number[]}} Face triangulation, or an empty sample.
 */
export function samplePlanarFaceWithHoles(face, surface, settings) {
    return samplePlanarMultiwireFace(face, surface, settings) ?? PlanarGeometry.createEmptySample()
}
