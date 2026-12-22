import { AffineTransform } from '../placement/transforms.mjs'
import { Vector3 } from '../placement/vector3-utils.mjs'
import { readStepMeshingParameters, StepMeshingParameterError } from '../../mesh/settings/step-meshing-parameters.mjs'
import { parseBrep } from './parser.mjs'
import { multiplyLocations, validateLocation } from './locations.mjs'
import { SolidModel } from './mesh.mjs'
import { decodeExchangeText } from './text.mjs'

/** @import { BrepDocument, BrepReference, BrepShape } from './types.mjs' */
/** @import { StepEntity } from '../../step/types.mjs' */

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
