import { SolidModel } from '../brep/exchange/mesh.mjs'
import { decodeExchangeText } from '../brep/exchange/text.mjs'
import { Vector3 } from '../brep/placement/vector3-utils.mjs'
import { readStepMeshingParameters, StepMeshingParameterError } from '../mesh/settings/step-meshing-parameters.mjs'
import { countAt, flagAt, numberAt, SolidDirectory, xyzAt } from './directory.mjs'
import { buildBlock, readCurve, readSurface } from './geometry.mjs'
import { parseIges } from './parser.mjs'

/** @import { StepEntity } from '../step/types.mjs' */
/** @import { IgesEntity } from './types.mjs' */

/**
 * Imports fixed-record IGES manifold solids and block primitives in directory order.
 * @param {string|ArrayBuffer|ArrayBufferView} buffer Source text, complete buffer or view of the selected bytes.
 * @param {object|null} [params=null] Requested length unit and meshing tolerances.
 * @param {{includeSurfaceNormals?: boolean}|null} [options=null] Set includeSurfaceNormals to retain analytical normals.
 * @returns {Promise<import('../api/types.mjs').ImportResult>} Indexed meshes or success false for malformed or unsupported geometry.
 * @throws {Error} Rejects for invalid meshing parameters.
 */
export async function ReadIgesFile(buffer, params = null, options = null) {
    const parameters = readStepMeshingParameters(params)
    try {
        const document = parseIges(decodeExchangeText(buffer))
        const model = new SolidModel()
        const solids = []
        const styles = []
        for (const entity of document.entities.values()) {
            if (entity.subordinate !== 0 || (entity.type !== 186 && entity.type !== 150)) {
                continue
            }
            const directory = new SolidDirectory(document, entity, parameters.linearUnit)
            const faceColors = []
            let propertyStart = 13
            if (entity.type === 150) {
                solids.push(buildBlock(model, directory, entity))
            } else {
                const solid = new ManifoldSolid(model, directory)
                solids.push(solid.transfer(entity, faceColors))
                propertyStart = 4 + 2 * countAt(entity, 3, 2)
            }
            styles.push({ name: directory.name(entity, propertyStart), color: directory.color(entity), faceColors })
        }
        if (!solids.length) {
            return { success: false }
        }
        const meshes = model.mesh(solids, parameters, options)
        if (meshes.length !== styles.length) {
            return { success: false }
        }
        const children = meshes.map((mesh, index) => {
            const { name, color, faceColors } = styles[index]
            mesh.name = name
            if (color) {
                mesh.color = color
            }
            for (const [i, face] of mesh.brep_faces.entries()) {
                face.color = faceColors[i] ?? null
            }
            return { name, meshes: [index], children: [] }
        })
        return { success: true, root: { name: '', meshes: [], children }, meshes }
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

/** Resolves a type 186 solid from shell, face, loop, edge and vertex directory pointers. */
class ManifoldSolid {
    #model
    #directory
    #vertices = new Map()
    #edges = new Map()
    #incidence = new Map()

    /**
     * @param {SolidModel} model Target mesh topology.
     * @param {SolidDirectory} directory Solid placement and file references.
     */
    constructor(model, directory) {
        this.#model = model
        this.#directory = directory
    }

    /**
     * @param {IgesEntity} entity Manifold solid pointing to its exterior and optional void shells.
     * @param {(number[]|null)[]} colors Receives face colors in shell traversal order.
     * @returns {StepEntity} Linked solid with shared boundaries.
     */
    transfer(entity, colors) {
        const outer = this.#shell(entity.params[1], flagAt(entity, 2), colors)
        const count = countAt(entity, 3, 2)
        const voids = []
        for (let i = 0; i < count; i++) {
            voids.push(this.#shell(entity.params[4 + 2 * i], flagAt(entity, 5 + 2 * i), colors))
        }
        return this.#model.solid(outer, voids)
    }

    /**
     * Checks that each shared edge has two uses before accepting a closed shell.
     * @param {number|string|null} pointer Type 514 directory pointer.
     * @param {boolean} forward Whether this occurrence follows the shell normals.
     * @param {(number[]|null)[]} colors Receives one color or null per emitted face.
     * @returns {StepEntity[]} Faces in shell order.
     */
    #shell(pointer, forward, colors) {
        const shell = this.#directory.entry(pointer, 514)
        const count = countAt(shell, 1, 2)
        const faces = []
        this.#incidence.clear()
        for (let i = 0; i < count; i++) {
            const face = this.#directory.entry(shell.params[2 + 2 * i], 510)
            const sameSense = flagAt(shell, 3 + 2 * i) === forward
            const surface = readSurface(this.#model, this.#directory, this.#directory.entry(face.params[1]))
            const loopCount = countAt(face, 2)
            if (!loopCount || !flagAt(face, 3)) {
                throw new SyntaxError('Expected an explicit exterior loop')
            }
            const bounds = []
            for (let j = 0; j < loopCount; j++) {
                const loop = this.#directory.entry(face.params[4 + j], 508)
                bounds.push(this.#model.bound(this.#uses(loop), j === 0, sameSense))
            }
            faces.push(this.#model.face(bounds, surface, sameSense))
            colors.push(this.#directory.color(face) ?? null)
        }
        if (!faces.length || this.#incidence.size === 0 || [...this.#incidence.values()].some((n) => n !== 2)) {
            throw new SyntaxError('Expected closed IGES shell')
        }
        return faces
    }

    /**
     * Transfers a loop in traversal order. Spatial edge curves determine the trim.
     * Parameter curves are optional and have separate pointers for each face.
     * @param {IgesEntity} loop Type 508 loop of oriented edge uses.
     * @returns {StepEntity[]} Ordered uses forming a connected closed boundary.
     */
    #uses(loop) {
        const count = countAt(loop, 1, 5)
        let offset = 2
        let first = null
        let last = null
        const uses = []
        for (let i = 0; i < count; i++) {
            if (flagAt(loop, offset)) {
                throw new SyntaxError('Expected an IGES edge use')
            }
            const list = this.#directory.entry(loop.params[offset + 1], 504)
            const edge = this.#edge(list, numberAt(loop, offset + 2))
            const forward = flagAt(loop, offset + 3)
            const start = edge.linkedArgs[forward ? 1 : 2]
            if (last && last !== start) {
                throw new SyntaxError('Disconnected IGES loop')
            }
            first ??= start
            last = edge.linkedArgs[forward ? 2 : 1]
            const usesSoFar = this.#incidence.get(edge) ?? 0
            if (usesSoFar === 2) {
                throw new SyntaxError('Non-manifold IGES edge')
            }
            this.#incidence.set(edge, usesSoFar + 1)
            uses.push(this.#model.use(edge, forward))
            const curves = countAt(loop, offset + 4, 2)
            offset += 5
            for (let j = 0; j < curves; j++) {
                this.#directory.entry(loop.params[offset + 1])
                offset += 2
            }
        }
        if (first !== last) {
            throw new SyntaxError('Unclosed IGES loop')
        }
        return uses
    }

    /**
     * Vertex identity is the list pointer plus a one-based index. Coordinates alone
     * cannot distinguish separate junctions placed at the same position.
     * @param {number|string|null} pointer Type 502 vertex list.
     * @param {number} index Position in that list, starting at one.
     * @returns {StepEntity} Shared topological vertex.
     */
    #vertex(pointer, index) {
        const list = this.#directory.entry(pointer, 502)
        if (!Number.isInteger(index) || index < 1 || index > countAt(list, 1, 3)) {
            throw new SyntaxError('Invalid IGES vertex index')
        }
        const key = list.id + ':' + index
        if (!this.#vertices.has(key)) {
            const point = this.#directory.point(xyzAt(list, 2 + 3 * (index - 1)), list)
            this.#vertices.set(key, this.#model.vertex(point))
        }
        return this.#vertices.get(key)
    }

    /**
     * Resolves the order of the edge's endpoints relative to its underlying curve.
     * @param {IgesEntity} list Type 504 list containing spatial curves and vertex selectors.
     * @param {number} index One-based edge index.
     * @returns {StepEntity} Unoriented edge shared by the adjacent faces.
     */
    #edge(list, index) {
        if (!Number.isInteger(index) || index < 1 || index > countAt(list, 1, 5)) {
            throw new SyntaxError('Invalid IGES edge index')
        }
        const key = list.id + ':' + index
        if (!this.#edges.has(key)) {
            const offset = 2 + 5 * (index - 1)
            const start = this.#vertex(list.params[offset + 1], numberAt(list, offset + 2))
            const end = this.#vertex(list.params[offset + 3], numberAt(list, offset + 4))
            const support = this.#directory.entry(list.params[offset])
            const { curve, first, last } = readCurve(this.#model, this.#directory, support)
            const a = start.linkedArgs[1].linkedArgs[1]
            const b = end.linkedArgs[1].linkedArgs[1]
            const direct = Vector3.squareDistance(first, a) + Vector3.squareDistance(last, b)
            const reversed = Vector3.squareDistance(first, b) + Vector3.squareDistance(last, a)
            this.#edges.set(key, this.#model.edge(start, end, curve, direct <= reversed))
        }
        return this.#edges.get(key)
    }
}
