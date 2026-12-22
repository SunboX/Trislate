import { AffineTransform } from '../../../src/brep/placement/transforms.mjs'
import { computeStoredTriangulationNormals } from '../../../src/mesh/serialization/triangulation-normals.mjs'

/**
 * Exports the shading normals of one face the way the mesh writer does.
 *
 * The exporter computes vertex normals from stored triangles, then transforms each unit direction with
 * the occurrence location and reverses it for a reversed face, including all zero sign bits.
 *
 * @param {number[][]} positions Face-local nodes before occurrence transforms and output rounding.
 * @param {number[]} indices Output-oriented triangle node indexes.
 * @param {boolean} [sameSense=true] Face orientation.
 * @param {number[][]|null} [normalMatrix=null] Occurrence transform applied before the face reversal.
 * @param {number|null} [placementTransformForm=null] Stored 3D transformation form; compound translations still normalize.
 * @returns {number[][]} Unit shading directions after the occurrence transform and face orientation.
 */
export function exportTriangulationNormals(positions, indices, sameSense = true, normalMatrix = null, placementTransformForm = null) {
    return computeStoredTriangulationNormals(positions, indices, sameSense).map((local) => {
        const transformed = normalMatrix ? AffineTransform.transformedDirectionVector(local, normalMatrix, placementTransformForm) : local
        return sameSense ? transformed : transformed.map((value) => -value)
    })
}
