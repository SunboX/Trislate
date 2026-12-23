import { StepMeshBuilder } from '../../mesh/mesh-builder.mjs'
import { ImportResultWriter } from '../../serialize/result-writer.mjs'
import { StepMeshingScope } from '../transfer/step-meshing-scope.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'
import { AffineTransform } from '../placement/transforms.mjs'
import { readStepMeshingParameters, StepMeshingParameterError } from '../../mesh/settings/length-unit-utils.mjs'
import { retainLinkedStepArguments } from '../../step/linker.mjs'
import { parseBrep, multiplyLocations, validateLocation } from './parser.mjs'

/** @import { StepEntity } from '../../step/types.mjs' */
/** @import { BrepDocument, BrepReference, BrepShape } from './types.mjs' */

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
     * Records never change after their creation, so the topology builder may convert each geometry once and share it.
     * @param {string} name EXPRESS entity name used by the shared topology builder.
     * @param {...unknown} args Already resolved record arguments.
     * @returns {StepEntity} The new entity, owned by this model.
     */
    entity(name, ...args) {
        const id = this.#entities.size + 1
        const entity = { type: 'entity', id, name, args, rawArgs: args, linkedArgs: retainLinkedStepArguments(args), parts: [] }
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
        const linkedArgs = retainLinkedStepArguments(parts)
        const entity = { type: 'complex_entity', id, name: null, args: parts, rawArgs: parts, linkedArgs, parts }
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

/**
 * Decodes the selected byte range of a text exchange file without reading adjacent data.
 * @param {string|ArrayBuffer|ArrayBufferView} buffer File contents or a view into a larger buffer.
 * @returns {string} Decoded records without an initial byte order mark.
 * @throws {TypeError} If the supplied value is neither text nor binary data.
 */
export function decodeExchangeText(buffer) {
    if (typeof buffer === 'string') {
        return buffer.replace(/^\uFEFF/, '')
    }
    if (buffer instanceof ArrayBuffer || ArrayBuffer.isView(buffer)) {
        return new TextDecoder().decode(buffer)
    }
    throw new TypeError('Expected an exchange file as text or bytes')
}

/**
 * Reads an ASCII boundary representation. The format has no length unit declaration,
 * so coordinates and absolute deflection stay in the model's own units.
 * @param {string|ArrayBuffer|ArrayBufferView} buffer File contents or a view of the relevant bytes.
 * @param {object|null} [params=null] Linear and angular deflection parameters.
 * @param {{includeSurfaceNormals?: boolean}|null} [options=null] Optional analytical normals.
 * @returns {Promise<import('../../api/types.mjs').ImportResult>} Meshes in occurrence order, or failure for invalid or unsupported geometry.
 * @throws {Error} Rejects on invalid meshing parameters.
 */
export async function ReadBrepFile(buffer, params = null, options = null) {
    const settings = readStepMeshingParameters(params)
    try {
        const document = parseBrep(decodeExchangeText(buffer))
        const meshes = new BrepAssembly(document).mesh(settings, options)
        const root = { name: '', meshes: meshes.map((_, index) => index), children: [] }
        return { success: true, root, meshes }
    } catch (error) {
        if (error instanceof StepMeshingParameterError) {
            throw error
        }
        if (globalThis.process?.env?.TRACE_CAD_IMPORT_FAILURE === '1') {
            console.error('TRACE_IMPORT_FAILURE', error)
        }
        return { success: false }
    }
}

/**
 * Converts a stored location to the matrix convention of the mesh placement and bounds code.
 * @param {number[]} location Row-major affine matrix without the homogeneous row.
 * @returns {number[][]} Homogeneous 4×4 matrix.
 */
function matrixOf(location) {
    return [location.slice(0, 4), location.slice(4, 8), location.slice(8, 12), [0, 0, 0, 1]]
}

/**
 * Resolves oriented uses of shared geometry. A location on a solid places the whole occurrence.
 * Locations inside the solid instead place its supports and vertices in that solid's local frame.
 */
class BrepAssembly {
    #document
    #model = new SolidModel()
    #edges = new Map()
    #vertices = new Map()
    // A compact acyclic definition graph may expand exponentially through repeated compounds.
    #remainingUses = 1_000_000

    /**
     * @param {BrepDocument} document Validated definition tables and oriented root.
     */
    constructor(document) {
        this.#document = document
    }

    /**
     * Collects solid and free-shell occurrences depth first. Isolated wires and vertices
     * have no triangles and therefore do not create meshes in the public assembly.
     * @param {object} parameters Meshing tolerances.
     * @param {{includeSurfaceNormals?: boolean}|null} options Optional analytical normals.
     * @returns {import('../../api/types.mjs').ImportMesh[]} Independent arrays for every occurrence.
     */
    mesh(parameters, options) {
        const items = []
        const placements = []
        const definitions = new Map()
        const identity = this.#document.locations[0]
        const stack = [{ ref: this.#document.root, parent: identity, forward: true }]
        while (stack.length) {
            const { ref, parent, forward } = stack.pop()
            const shape = this.#shape(ref)
            const location = this.#placed(parent, ref.location)
            const sense = forward === (ref.orientation !== '-')
            if (shape.type === 'Co' || shape.type === 'CS') {
                if (shape.children.length + stack.length > this.#remainingUses) {
                    throw new RangeError('Too many compound occurrences')
                }
                for (let i = shape.children.length - 1; i >= 0; i--) {
                    stack.push({ ref: shape.children[i], parent: location, forward: sense })
                }
                continue
            }
            if (!['So', 'Sh', 'Fa'].includes(shape.type)) {
                continue
            }
            const key = sense ? ref.id : -ref.id
            let definition = definitions.get(key)
            if (!definition) {
                const before = this.#remainingUses
                const item = this.#definition(shape, sense, identity)
                definition = { item, uses: before - this.#remainingUses }
                definitions.set(key, definition)
            } else {
                // Shared triangles still produce independent arrays for each occurrence.
                this.#remainingUses -= definition.uses
                if (this.#remainingUses < 0) {
                    throw new RangeError('Too many placed BREP entities')
                }
            }
            items.push(definition.item)
            placements.push(location === identity ? null : matrixOf(location))
        }
        return this.#model.mesh(items, parameters, options, placements)
    }

    /**
     * Builds each oriented definition once, independently of the placement of its uses.
     * @param {BrepShape} shape A solid, free shell or face.
     * @param {boolean} sense Cumulative orientation.
     * @param {number[]} identity Local origin of the definition.
     * @returns {StepEntity} Shared topology for subsequent placed instances.
     */
    #definition(shape, sense, identity) {
        if (shape.type === 'So') {
            const shells = shape.children.map((child) =>
                this.#shell(this.#shape(child, 'Sh'), this.#placed(identity, child.location), sense === (child.orientation !== '-'), true)
            )
            if (!shells.length) {
                throw new SyntaxError('A solid requires an outer shell')
            }
            return this.#model.solid(shells[0], shells.slice(1))
        }
        const faces = shape.type === 'Sh' ? this.#shell(shape, identity, sense, shape.closed) : [this.#face(shape, identity, sense)]
        return this.#model.entity(shape.closed && shape.type === 'Sh' ? 'CLOSED_SHELL' : 'OPEN_SHELL', '', faces)
    }

    /**
     * @param {BrepReference} ref Oriented use in the current occurrence.
     * @param {string|null} [kind=null] Required topological kind, or any at a compound boundary.
     * @returns {BrepShape} Definition in the reverse-numbered table.
     */
    #shape(ref, kind = null) {
        const shape = this.#document.shapes[ref.id]
        if (--this.#remainingUses < 0 || !shape || (kind && shape.type !== kind)) {
            throw new SyntaxError('Invalid or excessively expanded BREP topology')
        }
        return shape
    }

    /**
     * @param {number[]} parent Accumulated placement.
     * @param {number} index Local location index, with zero denoting identity.
     * @returns {number[]} Placement from local to parent model coordinates.
     */
    #placed(parent, index) {
        if (!index) {
            return parent
        }
        const matrix = multiplyLocations(parent, this.#document.locations[index])
        validateLocation(matrix)
        return matrix
    }

    /**
     * @param {BrepShape} shell Connected face set.
     * @param {number[]} location Placement within the solid.
     * @param {boolean} forward Accumulated orientation of the shell.
     * @param {boolean} closed Whether each edge must have two incident uses.
     * @returns {StepEntity[]} Oriented faces in stored traversal order.
     */
    #shell(shell, location, forward, closed) {
        if (!shell.children.length) {
            throw new SyntaxError('An empty shell has no geometry')
        }
        const incidence = closed ? new Map() : null
        const faces = shell.children.map((ref) =>
            this.#face(this.#shape(ref, 'Fa'), this.#placed(location, ref.location), forward === (ref.orientation !== '-'), incidence)
        )
        if (incidence && [...incidence.values()].some((count) => count !== 2)) {
            throw new SyntaxError('A closed shell must use each edge twice')
        }
        return faces
    }

    /**
     * @param {BrepShape} face Trimmed surface definition.
     * @param {number[]} location Placement shared by the face and its children.
     * @param {boolean} forward Whether the face follows its surface orientation.
     * @param {Map<StepEntity, number>|null} [incidence=null] Accumulates edge uses within a closed shell, counting both sides of a seam.
     * @returns {StepEntity} Face with wires composed into the oriented face frame.
     */
    #face(face, location, forward, incidence = null) {
        const geometry = this.#document.surfaces[face.surface]
        const matrix = matrixOf(this.#placed(location, face.location))
        const { frame, direct, scale } = this.#frame(geometry, matrix)
        const radius = geometry[13] * scale
        let surface
        switch (geometry[0]) {
            case 1:
                surface = this.#model.entity('PLANE', '', frame)
                break
            case 2:
                surface = this.#model.entity('CYLINDRICAL_SURFACE', '', frame, radius)
                break
            case 3:
                surface = this.#model.entity('CONICAL_SURFACE', '', frame, radius, geometry[14])
                break
            case 4:
                surface = this.#model.entity('SPHERICAL_SURFACE', '', frame, radius)
                break
            case 5:
                surface = this.#model.entity('TOROIDAL_SURFACE', '', frame, radius, geometry[14] * scale)
                break
            default:
                throw new SyntaxError('Unsupported BREP surface')
        }
        const bounds = face.children.map((ref, index) => {
            const wire = this.#shape(ref, 'Wi')
            const local = this.#placed(location, ref.location)
            // Wire storage need not follow traversal order, but every endpoint must
            // have as many incoming uses as outgoing ones in a closed boundary.
            const balance = new Map()
            const uses = wire.children.map((child) => {
                const edge = this.#edge(child, local)
                const positive = child.orientation !== '-'
                const start = edge.linkedArgs[positive ? 1 : 2]
                const end = edge.linkedArgs[positive ? 2 : 1]
                balance.set(start, (balance.get(start) ?? 0) + 1)
                balance.set(end, (balance.get(end) ?? 0) - 1)
                if (incidence) {
                    incidence.set(edge, (incidence.get(edge) ?? 0) + 1)
                }
                return this.#model.use(edge, positive)
            })
            if ([...balance.values()].some((value) => value !== 0)) {
                throw new SyntaxError('Open face boundary')
            }
            // The stored wire is relative to the surface. The shared topology builder
            // expects the orientation after composition with the owning face.
            return this.#model.bound(uses, index === 0, forward === (ref.orientation !== '-'))
        })
        return this.#model.face(bounds, surface, forward === direct)
    }

    /**
     * @param {number[]} geometry Type, origin, Z, X and Y axes, then shape parameters.
     * @param {number[][]} matrix Local placement of the supporting geometry.
     * @returns {{frame: StepEntity, direct: boolean, scale: number}} Right-handed placement, source handedness and radius scale.
     */
    #frame(geometry, matrix) {
        const origin = AffineTransform.evaluatedPosition(geometry.slice(1, 4), matrix)
        const z = AffineTransform.direction(geometry.slice(4, 7), matrix)
        const x = AffineTransform.direction(geometry.slice(7, 10), matrix)
        const y = AffineTransform.direction(geometry.slice(10, 13), matrix)
        const handedness = Vector3.dot(Vector3.cross(x, y), z)
        if (!(Math.abs(Math.abs(handedness) - 1) < Math.sqrt(Number.EPSILON))) {
            throw new SyntaxError('Invalid BREP frame')
        }
        return { frame: this.#model.frame(origin, z, x), direct: handedness > 0, scale: Math.hypot(...matrix[0].slice(0, 3)) }
    }

    /**
     * @param {BrepReference} ref Edge use, with orientation applied by the wire.
     * @param {number[]} parent Wire placement.
     * @returns {StepEntity} Shared edge in increasing curve parameter order.
     */
    #edge(ref, parent) {
        const edge = this.#shape(ref, 'Ed')
        const location = this.#placed(parent, ref.location)
        const key = [ref.id, ...location].join(',')
        if (this.#edges.has(key)) {
            return this.#edges.get(key)
        }
        const start = this.#vertex(
            edge.children.find((child) => child.orientation === '+'),
            location
        )
        const end = this.#vertex(
            edge.children.find((child) => child.orientation === '-'),
            location
        )
        const geometry = this.#document.curves[edge.curve]
        if (!(edge.last > edge.first)) {
            throw new SyntaxError('A spatial curve requires an increasing parameter interval')
        }
        const matrix = matrixOf(this.#placed(location, edge.location))
        let curve
        let sameSense = true
        if (geometry?.[0] === 1) {
            const origin = this.#model.point(AffineTransform.evaluatedPosition(geometry.slice(1, 4), matrix))
            const direction = this.#model.direction(AffineTransform.direction(geometry.slice(4, 7), matrix))
            curve = this.#model.entity('LINE', '', origin, this.#model.entity('VECTOR', '', direction, 1))
        } else if (geometry?.[0] === 2 || geometry?.[0] === 3) {
            if (geometry[13] <= 0 || (geometry[0] === 3 && !(geometry[14] > 0 && geometry[14] <= geometry[13]))) {
                throw new SyntaxError('Invalid conic radii')
            }
            const { frame, direct, scale } = this.#frame(geometry, matrix)
            sameSense = direct
            curve =
                geometry[0] === 2
                    ? this.#model.entity('CIRCLE', '', frame, geometry[13] * scale)
                    : this.#model.entity('ELLIPSE', '', frame, geometry[13] * scale, geometry[14] * scale)
        } else {
            throw new SyntaxError('Unsupported BREP edge geometry')
        }
        const record = this.#model.edge(start, end, curve, sameSense)
        // Preserve the serialized interval, including rounded angular limits. Projecting
        // vertices back onto the support can move samples across a triangulation tie.
        if (geometry[0] === 1) {
            const scale = Math.hypot(...matrix[0].slice(0, 3))
            record.transferredParameterRange = [edge.first * scale, edge.last * scale]
        } else {
            const span = edge.last - edge.first
            if (!(span > 0 && span <= 2 * Math.PI + 1e-9)) {
                throw new SyntaxError('Invalid periodic edge range')
            }
            record.transferredParameterRange = sameSense ? [edge.first, edge.last] : [-edge.last, -edge.first]
        }
        this.#edges.set(key, record)
        return record
    }

    /**
     * @param {BrepReference} ref Oriented endpoint of the edge.
     * @param {number[]} parent Edge placement.
     * @returns {StepEntity} Vertex reused by every edge with the same definition and placement.
     */
    #vertex(ref, parent) {
        if (!ref) {
            throw new SyntaxError('Missing BREP endpoint')
        }
        const vertex = this.#shape(ref, 'Ve')
        const location = this.#placed(parent, ref.location)
        const key = [ref.id, ...location].join(',')
        if (!this.#vertices.has(key)) {
            this.#vertices.set(key, this.#model.vertex(AffineTransform.evaluatedPosition(vertex.point, matrixOf(location))))
        }
        return this.#vertices.get(key)
    }
}
