import { StepMeshBuilder } from '../../mesh/mesh-builder.mjs'
import { ImportResultWriter } from '../../serialize/result-writer.mjs'
import { StepMeshingScope } from '../transfer/private-step-meshing-scope.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'

/** @import { StepEntity } from '../../step/types.mjs' */

/**
 * Builds linked topology in memory for exchange formats with explicit face, edge and vertex records.
 * Each entity has a unique identity so adjacent faces can share an edge without merging coincident parts.
 */
export class SolidModel {
    /** @type {Map<number, StepEntity>} */
    #entities = new Map()
    #faceCounts = new Map()

    /**
     * Adds one resolved geometry or topology record. References are objects from this model.
     * @param {string} name EXPRESS entity name used by the shared topology builder.
     * @param {...unknown} args Already resolved record arguments.
     * @returns {StepEntity} The new entity, owned by this model.
     */
    entity(name, ...args) {
        const id = this.#entities.size + 1
        const entity = { type: 'entity', id, name, args, rawArgs: args, linkedArgs: args, parts: [] }
        this.#entities.set(id, entity)
        return entity
    }

    /**
     * Joins the basis, knot and weight components of a rational curve or surface.
     * @param {StepEntity[]} parts Component declarations with resolved arguments.
     * @returns {StepEntity} Single complex geometry record.
     */
    complex(parts) {
        const id = this.#entities.size + 1
        const entity = { type: 'complex_entity', id, name: null, args: parts, rawArgs: parts, linkedArgs: parts, parts }
        this.#entities.set(id, entity)
        return entity
    }

    /**
     * @param {number[]} xyz Position in the output coordinate system.
     * @returns {StepEntity} Cartesian point.
     */
    point(xyz) {
        if (xyz.length !== 3 || !xyz.every(Number.isFinite)) {
            throw new RangeError('Expected three finite coordinates')
        }
        return this.entity('CARTESIAN_POINT', '', xyz)
    }

    /**
     * @param {number[]} xyz Nonzero 3D direction ratios.
     * @returns {StepEntity} Direction independent of model length units.
     */
    direction(xyz) {
        if (xyz.length !== 3 || !xyz.every(Number.isFinite) || !xyz.some(Boolean)) {
            throw new RangeError('Expected a nonzero finite direction')
        }
        return this.entity('DIRECTION', '', xyz)
    }

    /**
     * @param {number[]} origin Frame origin in model coordinates.
     * @param {number[]} z Normal or axis of revolution.
     * @param {number[]} x In-plane axis defining the zero angle.
     * @returns {StepEntity} Right-handed surface or curve placement.
     */
    frame(origin, z, x) {
        if (!Vector3.cross(z, x).some(Boolean)) {
            throw new RangeError('A frame requires two independent axes')
        }
        return this.entity('AXIS2_PLACEMENT_3D', '', this.point(origin), this.direction(z), this.direction(x))
    }

    /**
     * @param {number[]} xyz Position at a topological junction.
     * @returns {StepEntity} Vertex to reuse at incident edges.
     */
    vertex(xyz) {
        return this.entity('VERTEX_POINT', '', this.point(xyz))
    }

    /**
     * @param {StepEntity} start First vertex in edge order.
     * @param {StepEntity} end Last vertex in edge order.
     * @param {StepEntity|null} [curve=null] Support curve, defaulting to the line through the vertices.
     * @param {boolean} [sameSense=true] Whether increasing curve parameter follows edge order.
     * @returns {StepEntity} Shared unoriented edge.
     */
    edge(start, end, curve = null, sameSense = true) {
        if (!curve) {
            const point = start.linkedArgs[1]
            const delta = Vector3.subtract(end.linkedArgs[1].linkedArgs[1], point.linkedArgs[1])
            curve = this.entity('LINE', '', point, this.entity('VECTOR', '', this.direction(delta), Math.hypot(...delta)))
        }
        return this.entity('EDGE_CURVE', '', start, end, curve, sameSense ? '.T.' : '.F.')
    }

    /**
     * @param {StepEntity} edge Edge shared by incident faces.
     * @param {boolean} forward Whether the loop follows the edge from start to end.
     * @returns {StepEntity} One occurrence of the edge in a wire.
     */
    use(edge, forward) {
        return this.entity('ORIENTED_EDGE', '', null, null, edge, forward ? '.T.' : '.F.')
    }

    /**
     * @param {StepEntity[]} uses Edge occurrences in boundary order.
     * @param {boolean} [outer=true] Whether this is the exterior boundary.
     * @param {boolean} [forward=true] Whether the boundary uses the wire's orientation.
     * @returns {StepEntity} Face boundary with its own wire identity.
     */
    bound(uses, outer = true, forward = true) {
        if (!uses.length) {
            throw new SyntaxError('A boundary requires edges')
        }
        return this.entity(outer ? 'FACE_OUTER_BOUND' : 'FACE_BOUND', '', this.entity('EDGE_LOOP', '', uses), forward ? '.T.' : '.F.')
    }

    /**
     * @param {StepEntity[]} bounds Exterior and interior wires.
     * @param {StepEntity} surface Supporting surface.
     * @param {boolean} [sameSense=true] Whether the face normal follows the surface normal.
     * @returns {StepEntity} Oriented, trimmed face.
     */
    face(bounds, surface, sameSense = true) {
        if (!bounds.length) {
            throw new SyntaxError('Expected a trimmed face')
        }
        return this.entity('ADVANCED_FACE', '', bounds, surface, sameSense ? '.T.' : '.F.')
    }

    /**
     * @param {StepEntity[]} faces Outer shell in file order.
     * @param {StepEntity[][]} [voidShells=[]] Interior shells, one face list per cavity.
     * @returns {StepEntity} Boundary representation of a solid.
     */
    solid(faces, voidShells = []) {
        const shell = this.entity('CLOSED_SHELL', '', faces)
        const holes = voidShells.map((list) => this.entity('ORIENTED_CLOSED_SHELL', '', null, this.entity('CLOSED_SHELL', '', list), '.T.'))
        const solid = holes.length ? this.entity('BREP_WITH_VOIDS', '', shell, holes) : this.entity('MANIFOLD_SOLID_BREP', '', shell)
        this.#faceCounts.set(
            solid,
            voidShells.reduce((total, list) => total + list.length, faces.length)
        )
        return solid
    }

    /**
     * Samples the complete shape together so relative deflection uses its full bounding box.
     * Coordinates have already been converted to the desired unit by the format reader.
     * @param {StepEntity[]} solids Ordered solids or shells in the same coordinate system.
     * @param {object} parameters Unit and deflection parameters normalized by the reader.
     * @param {{includeSurfaceNormals?: boolean}|null} [options=null] Optional analytical normals.
     * @param {(number[][]|null)[]|null} [placements=null] Explicit 4×4 matrices, or null for unplaced geometry.
     * @returns {import('../../api/types.mjs').ImportMesh[]} Independent public mesh arrays.
     * @throws {Error} If a shape is empty or a sampled coordinate or normal is nonfinite.
     */
    mesh(solids, parameters, options = null, placements = null) {
        if (!solids.length) {
            throw new RangeError('No surface geometry')
        }
        // A shared definition is meshed once in its first occurrence's frame. All
        // parent placements still contribute to the bounds used for deflection.
        const definitions = new Map()
        const children = solids.map((solid, index) => {
            if (!definitions.has(solid)) {
                const representation = this.entity('ADVANCED_BREP_SHAPE_REPRESENTATION', '', [solid], null)
                definitions.set(solid, { id: representation.id, kind: 'part', name: '', children: [], representation })
            }
            const matrix = placements?.[index]
            // Explicit matrices require direction normalization even for pure translations.
            const placement = matrix ? { transform: { matrix, form: 7 } } : null
            return { id: -(index + 1), kind: 'assembly', name: '', placement, children: [definitions.get(solid)] }
        })
        const root = { id: 0, kind: 'assembly', name: '', children }
        const document = { entities: this.#entities }
        const units = { length: { name: parameters.linearUnit, precision: 1e-7 } }
        const nodes = new Map([root, ...children, ...definitions.values()].map((node) => [node.id, node]))
        const assembly = { roots: [root], nodes, units }
        const settings = { deferOccurrenceAttributes: true, includeSurfaceNormals: options?.includeSurfaceNormals === true }
        const lookup = StepMeshingScope.withPrivateStepMeshingInputs(() => StepMeshBuilder.build(document, assembly, parameters, settings))
        for (const [solid, node] of definitions) {
            const groups = lookup.get(node.id) ?? []
            const expected = this.#faceCounts.get(solid) ?? solid.linkedArgs[1].length
            // A transferred shell can lose a face when its trim cannot be resolved.
            // Publishing the remaining triangles would turn a solid into an open surface.
            if (!expected || groups.reduce((count, group) => count + group.brep_faces.length, 0) !== expected) {
                throw new RangeError('Incomplete surface geometry')
            }
        }
        const { meshes } = ImportResultWriter.write(assembly, lookup)
        for (const mesh of meshes) {
            if (
                mesh.brep_faces.some((face) => face.last < face.first) ||
                Object.values(mesh.attributes).some((attribute) => !attribute.array.every(Number.isFinite))
            ) {
                throw new RangeError('Invalid solid geometry')
            }
            mesh.name = ''
        }
        return meshes
    }
}
