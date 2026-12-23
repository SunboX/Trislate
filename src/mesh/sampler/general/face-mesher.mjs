import { PlanarGeometry } from '../planar/geometry-utils.mjs'
import { BoundaryCheck } from './boundary-check.mjs'
import { ParameterLoops } from './parameter-loops.mjs'
import { RegionMesh } from './region-mesh.mjs'
import { SurfaceChart } from './surface-chart.mjs'
import { TrimmedRegions } from './trimmed-regions.mjs'

const DEFAULT_ANGULAR_DEFLECTION = 0.35
const RELATIVE_MINIMUM_SIZE = 0.1
const RELATIVE_POINT_TOLERANCE = 1e-3
const RELATIVE_AREA_TOLERANCE = 0.01
const RELATIVE_GAP_TOLERANCE = 0.5

/**
 * Meshes a face with any combination of wires on any surface.
 *
 * The other samplers follow the reference step by step for one kind of face each. This one needs only closed wires, the parameters of
 * their nodes and a surface that can be evaluated. It handles faces for which no other sampler exists.
 */
export class GeneralFaceMesher {
    /**
     * Replaces a mesh that does not cover its face.
     * @param {object} face Face topology.
     * @param {object|null} surface Support surface.
     * @param {{faceChordTolerance: number, angularDeflection?: number}} settings Meshing settings of the face in document units.
     * @param {{positions: number[][], normals: number[][], indices: ArrayLike<number>}} sample Mesh of another sampler, which can be
     *     empty.
     * @returns {{positions: number[][], normals: number[][], indices: ArrayLike<number>}} The given mesh when it covers the face or
     *     when there is no better one, otherwise a new mesh.
     */
    static complete(face, surface, settings, sample) {
        if (!surface) {
            return sample
        }
        const check = new BoundaryCheck(face, surface, settings)
        const result = sample.indices.length > 0 ? check.compare(sample) : null
        if (result?.endsAtWires && !result.hasReversedWire) {
            return sample
        }
        const generalSample = GeneralFaceMesher.sample(face, surface, settings)
        const generalResult = generalSample.indices.length > 0 ? check.compare(generalSample) : null
        if (!generalResult?.endsAtWires) {
            return sample
        }
        // A wire can run against both meshes. Then the file states the wrong direction, and the first mesh is right.
        const isFilled = result?.endsAtWires && generalResult.gap < RELATIVE_GAP_TOLERANCE * result.gap
        const [area, generalArea] = [sample, generalSample].map((mesh) => BoundaryCheck.measureArea(mesh))
        const isOtherArea = Math.abs(area - generalArea) > RELATIVE_AREA_TOLERANCE * generalArea
        return !result?.endsAtWires || (isFilled && isOtherArea) ? generalSample : sample
    }

    /**
     * Meshes a face between the shared polygons of its edges.
     * @param {object} face Face topology.
     * @param {object|null} surface Support surface.
     * @param {{faceChordTolerance: number, angularDeflection?: number}} settings Meshing settings of the face in document units.
     * @returns {{positions: number[][], normals: number[][], indices: number[]}} Mesh of the face, without triangles when its wires do
     *     not bound exactly one region.
     */
    static sample(face, surface, settings) {
        const deflection = settings.faceChordTolerance
        if (!surface || !(deflection > 0)) {
            return PlanarGeometry.createEmptySample()
        }
        const limits = {
            deflection,
            angle: settings.angularDeflection > 0 ? settings.angularDeflection : DEFAULT_ANGULAR_DEFLECTION,
            minimumSize: RELATIVE_MINIMUM_SIZE * deflection
        }
        const chart = new SurfaceChart(surface, RELATIVE_POINT_TOLERANCE * deflection)
        const loops = ParameterLoops.resolve(face, surface, chart, settings)
        const region = loops && new TrimmedRegions(chart, limits).assemble(loops)
        if (!region) {
            return PlanarGeometry.createEmptySample()
        }
        const mesh = new RegionMesh(region, chart, limits)
        if (!mesh.isSimple) {
            return PlanarGeometry.createEmptySample()
        }
        mesh.refine()
        return GeneralFaceMesher.#buildSample(mesh, face.sameSense !== false)
    }

    /**
     * Converts a mesh of the parameter plane.
     * @param {RegionMesh} mesh Refined mesh.
     * @param {boolean} sameSense Whether the face has the direction of its surface.
     * @returns {{positions: number[][], normals: number[][], indices: number[], preserveVertices: boolean, retainedBoundaryVertexCount: number}}
     *     Sample with the used nodes only.
     */
    static #buildSample(mesh, sameSense) {
        const { nodes } = mesh
        // The triangles at a pole have two corners at the same point.
        const triangles = mesh.triangles.filter(
            ([first, second, third]) =>
                nodes[first].position !== nodes[second].position &&
                nodes[second].position !== nodes[third].position &&
                nodes[third].position !== nodes[first].position
        )
        const used = [...new Set(triangles.flat())].sort((first, second) => first - second)
        const vertexByNode = new Map(used.map((node, vertex) => [node, vertex]))
        return {
            positions: used.map((node) => nodes[node].position),
            normals: used.map((node) => (sameSense ? nodes[node].normal : nodes[node].normal.map((value) => -value))),
            indices: triangles.flatMap(([first, second, third]) =>
                (sameSense ? [first, second, third] : [first, third, second]).map((node) => vertexByNode.get(node))
            ),
            preserveVertices: true,
            retainedBoundaryVertexCount: used.filter((node) => node < mesh.boundaryNodeCount).length
        }
    }
}
