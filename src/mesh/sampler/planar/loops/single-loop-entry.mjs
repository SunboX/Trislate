import { DegenerateMeshingEdge } from '../../wires/meshing-edge-degeneration.mjs'
import { CircularBoundGeometry } from '../../geometry/circular-bound-descriptors.mjs'
import { PlanarGeometry } from '../geometry-utils.mjs'
import { sampleSingleLoopPlanarWire } from './single-loop-planar-wire.mjs'
import { triangulatePlanarWire } from './wire-replay.mjs'

/**
 * Triangulates a planar face with one wire from its retained edge pcurves.
 *
 * Meshing algorithm selection uses the same boundary-only Watson algorithm for every
 * planar wire. Face meshing skips a face whose wires mesh repair left crossing,
 * and face triangulation storage marks a face without triangles as failed.
 * Neither case has another triangulation to fall back on, so an unusable wire is empty here.
 *
 * @param {object} face Topological face with one bound.
 * @param {object} surface Plane descriptor.
 * @param {object} settings Meshing settings and shared edge context.
 * @returns {{positions: number[][], normals: number[][], indices: number[], replayComplete?: boolean}} Face triangulation, or an empty sample.
 */
export function sampleSingleLoopFace(face, surface, settings) {
    const edges = face.bounds[0]?.edges ?? []
    if (edges.length && edges.every((edge) => DegenerateMeshingEdge.isDegeneratedEdge(edge, settings))) {
        return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
    }
    // Mesh repair can refine a two-edge wire after endpoint-only sampling.
    // Let its retained pcurve frontier establish whether it bounds material.
    const wire = sampleSingleLoopPlanarWire(face, surface, settings)
    if (!wire) {
        return PlanarGeometry.createEmptySample()
    }
    const { positions, indices } = triangulatePlanarWire(face, surface, null, settings, wire)
    if (indices.length === 0) {
        return { ...PlanarGeometry.createEmptySample(), replayComplete: true }
    }
    const normal = CircularBoundGeometry.orientedSurfaceNormal(surface, face.sameSense)
    return PlanarGeometry.orientSampleWinding(
        { positions, normals: PlanarGeometry.createRepeatedNormals(positions.length, normal), indices, preserveUnusedVertices: true },
        normal
    )
}
