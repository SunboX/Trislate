import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'

const ORIGIN = [1, 2, 0]
const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.15 }

/** @type {Record<string, {line: number[], path: number[]}>} Directions of the line and of its path. */
const sweeps = {
    square: { line: [0.6, -0.8, 0], path: [0, 0, 1] },
    skew: { line: [0.6, -0.8, 0.5], path: [0, 0, 1] },
    'against the line': { line: [0.6, -0.8, 0.9], path: [0.1, 0.3, -1] }
}

/** Writes faces on the plane that a line sweeps along a straight path. */
class SweptPlane {
    #file = new GeneratedStepFaces()
    #line
    #path
    #lengths
    #basis

    /**
     * Writes the surface.
     * @param {{line: number[], path: number[]}} sweep Directions of the line and of its path.
     * @param {number[]} [lengths=[1, 1]] Lengths of both vectors in the file. The parameters of the surface count such vectors.
     */
    constructor({ line, path }, lengths = [1, 1]) {
        const file = this.#file
        this.#line = Vector3.normalize(line)
        this.#path = Vector3.normalize(path)
        this.#lengths = lengths
        const [along, sweep] = [this.#line, this.#path].map((direction, index) =>
            file.add(`VECTOR('',${file.direction(direction)},${lengths[index].toFixed(3)})`)
        )
        const profile = file.add(`LINE('',${file.point(ORIGIN)},${along})`)
        this.#basis = file.add(`SURFACE_OF_LINEAR_EXTRUSION('',${profile},${sweep})`)
    }

    /** @returns {number[]} Unit normal of the surface. */
    get normal() {
        return Vector3.normalize(Vector3.cross(this.#line, this.#path))
    }

    /**
     * Evaluates the surface.
     * @param {number} u Distance along the line.
     * @param {number} v Distance along the path.
     * @returns {number[]} XYZ position.
     */
    place(u, v) {
        return ORIGIN.map((value, axis) => value + u * this.#line[axis] + v * this.#path[axis])
    }

    /**
     * Writes a face with a round hole in a parallelogram.
     * @param {number} from Distance along the line at which the face begins.
     * @param {boolean} sameSense Direction of the face against the surface.
     * @param {boolean} [hasParameterCurves=false] Whether the straight edges have curves in the parameters of the surface.
     * @returns {{bytes: Uint8Array, area: number, border: number}} STEP file, area of the face and length of its border.
     */
    writeFace(from, sameSense, hasParameterCurves = false) {
        const file = this.#file
        const corners = [
            [from, 0.5],
            [from + 4, 0.5],
            [from + 4, 3.5],
            [from, 3.5]
        ]
        const outline = corners.map((start, index) => this.#edge(start, corners[(index + 1) % 4], hasParameterCurves))
        const center = this.place(from + 2, 2)
        const radius = 0.7
        const vertex = Vector3.add(center, Vector3.scale(this.#line, radius))
        const hole = file.arc(center, radius, vertex, vertex, { axis: Vector3.scale(this.normal, -1), reference: this.#line })
        const wires = [outline, [hole]]
        file.face(this.#basis, sameSense ? wires : wires.map(GeneratedStepFaces.reverse), { sameSense })
        const sine = Math.hypot(...Vector3.cross(this.#line, this.#path))
        return { bytes: file.bytes(), area: 12 * sine - Math.PI * radius ** 2, border: 14 + 2 * Math.PI * radius }
    }

    /**
     * Writes a part of the surface that another surface moves along the normal.
     * @param {number} distance Distance along the normal.
     * @returns {Uint8Array} STEP file with a set of surfaces. The part has the lengths 4 and 3 along both directions.
     */
    writeOffset(distance) {
        const file = this.#file
        const [along, sweep] = this.#lengths
        const part = file.trim(this.#basis, [6 / along, 10 / along], [1 / sweep, 4 / sweep])
        return file.bytes({ surfaces: [file.add(`OFFSET_SURFACE('',${part},${distance.toFixed(3)},.F.)`)] })
    }

    /**
     * Writes a straight edge.
     * @param {number[]} start Distances along the line and along the path.
     * @param {number[]} end Distances at the end.
     * @param {boolean} hasParameterCurve Whether the file also states the edge in the parameters of the surface.
     * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge} Edge.
     */
    #edge(start, end, hasParameterCurve) {
        const file = this.#file
        const [first, last] = [start, end].map(([u, v]) => this.place(u, v))
        if (!hasParameterCurve) {
            return file.line(first, last)
        }
        const length = Math.hypot(...Vector3.subtract(last, first))
        const curve = file.add(`LINE('',${file.point(first)},${this.#vector(Vector3.subtract(last, first), 1)})`)
        // Both curves run through the same parameters, so the vector of the second one covers the way of a millimeter.
        const from = start.map((value, axis) => value / this.#lengths[axis])
        const way = end.map((value, axis) => (value - start[axis]) / this.#lengths[axis])
        const line = file.add(
            `LINE('',${file.add(`CARTESIAN_POINT('',(${from.map((value) => value.toFixed(12)).join()}))`)},` +
                `${this.#vector(way, Math.hypot(...way) / length)})`
        )
        const context = file.add("(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('',''))")
        const pcurve = file.add(`PCURVE('',${this.#basis},${file.add(`DEFINITIONAL_REPRESENTATION('',(${line}),${context})`)})`)
        return file.edge(file.add(`SURFACE_CURVE('',${curve},(${pcurve}),.PCURVE_S1.)`), first, last)
    }

    /**
     * Writes a vector in space or in the parameter plane.
     * @param {number[]} direction Direction of any length.
     * @param {number} length Length of the vector.
     * @returns {string} Entity reference.
     */
    #vector(direction, length) {
        const ratios = direction.map((value) => value.toFixed(12)).join()
        return this.#file.add(`VECTOR('',${this.#file.add(`DIRECTION('',(${ratios}))`)},${length.toFixed(12)})`)
    }
}

test('an extruded line forms a plane without ends', async () => {
    for (const [name, sweep] of Object.entries(sweeps)) {
        for (const from of [-9, 0, 0.6, 5, 300]) {
            for (const [sameSense, lengths, hasParameterCurves, parameters] of [
                [true, [1, 1], false, null],
                [false, [25, 2], false, fine],
                [true, [25, 2], true, null],
                [false, [0.1, 1], true, fine]
            ]) {
                const plane = new SweptPlane(sweep, lengths)
                const { bytes, area, border } = plane.writeFace(from, sameSense, hasParameterCurves)
                const mesh = MeshMeasures.ofResult(await ReadStepFile(bytes, parameters))
                const message = `${name} from ${from}, ${lengths}, ${hasParameterCurves}: ${JSON.stringify({ area, border, mesh })}`
                assert.ok(Math.abs(mesh.area - area) < 0.02 * area, message)
                assert.ok(Math.abs(mesh.border - border) < 0.02 * border, message)
                assert.ok(mesh.folded < 1e-6 * area, message)
                const direction = sameSense ? 1 : -1
                assert.ok(Math.abs(direction * Vector3.dot(mesh.vector, plane.normal) - area) < 0.02 * area, message)
            }
        }
    }
})

test('an offset moves the limits of a swept plane as well', async () => {
    for (const [name, sweep] of Object.entries(sweeps)) {
        for (const distance of [2.5, -1]) {
            const plane = new SweptPlane(sweep, [25, 2])
            const result = await ReadStepFile(plane.writeOffset(distance), null)
            const corners = [
                [6, 1],
                [10, 1],
                [10, 4],
                [6, 4]
            ].map(([u, v]) => Vector3.add(plane.place(u, v), Vector3.scale(plane.normal, distance)))
            assert.equal(result.meshes.length, 1, name)
            const { array } = result.meshes[0].attributes.position
            const positions = Array.from({ length: array.length / 3 }, (unused, index) => array.slice(3 * index, 3 * index + 3))
            for (const corner of corners) {
                const gaps = positions.map((position) => Math.hypot(...corner.map((value, axis) => value - position[axis])))
                assert.ok(Math.min(...gaps) < 1e-4, `${name}, ${distance}: no node at ${corner}`)
            }
            const { area, vector } = MeshMeasures.ofResult(result)
            const expected = 12 * Math.hypot(...Vector3.cross(...[sweep.line, sweep.path].map((direction) => Vector3.normalize(direction))))
            assert.ok(Math.abs(area - expected) < 1e-3 * expected, `${name}, ${distance}: ${area} instead of ${expected}`)
            assert.ok(Vector3.dot(vector, plane.normal) > 0, name)
        }
    }
})
