import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'

const TAU = 2 * Math.PI
const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.15 }

/**
 * A line that turns around the Z axis.
 * @typedef {object} RevolvedLine
 * @property {number[]} origin Point of the line at parameter 0.
 * @property {number[]} direction Unit direction.
 * @property {number[]} range Parameters at which the faces begin and end. Points beyond the axis turn the normal around.
 */

/** @type {Record<string, RevolvedLine>} */
const lines = {
    'cylinder along the axis': { origin: [2, 0, 0], direction: [0, 0, 1], range: [1, 3] },
    'cylinder against the axis': { origin: [2, 0, 5], direction: [0, 0, -1], range: [1, 3] },
    'cone up and outwards': { origin: [1, 0, 0], direction: tilt(0.6, 1), range: [1, 3] },
    'cone up and inwards': { origin: [4, 0, 0], direction: tilt(-0.6, 1), range: [1, 3] },
    'cone down and outwards': { origin: [1, 0, 4], direction: tilt(0.6, -1), range: [1, 3] },
    'cone down and inwards': { origin: [4, 0, 4], direction: tilt(-0.6, -1), range: [1, 3] },
    'cone from its tip': { origin: [0, 0, 0], direction: tilt(0.6, 1), range: [1, 3] },
    'cone beyond its tip': { origin: [-1, 0, 0], direction: tilt(0.6, 1), range: [3, 5] },
    'plane outwards': { origin: [0.5, 0, 1], direction: [1, 0, 0], range: [0.5, 2.5] },
    'plane inwards': { origin: [5, 0, 1], direction: [-1, 0, 0], range: [1, 3] },
    'plane from the axis': { origin: [0, 0, 1], direction: [1, 0, 0], range: [1, 3] },
    'plane of a line beside the axis': { origin: [0, 1, 1], direction: [1, 0, 0], range: [1, 3] },
    'hyperboloid with its waist': { origin: [2, 0, 0], direction: [0, Math.sin(0.5), Math.cos(0.5)], range: [-2, 2] },
    'hyperboloid beside its waist': { origin: [2, 0, 0], direction: [0, Math.sin(0.5), Math.cos(0.5)], range: [1, 3] },
    'hyperboloid against the axis': { origin: [2, 0, 0], direction: [0, Math.sin(0.5), -Math.cos(0.5)], range: [1, 3] },
    'nearly flat cone': { origin: [1, 0, 0], direction: [Math.cos(1e-6), 0, Math.sin(1e-6)], range: [1, 3] },
    'nearly straight cylinder': { origin: [1, 0, 0], direction: [Math.sin(1e-6), 0, Math.cos(1e-6)], range: [1, 3] }
}

/**
 * Returns a direction in the XZ plane.
 * @param {number} angle Angle against the Z axis, positive away from it.
 * @param {1|-1} sign Direction along the Z axis.
 * @returns {number[]} Unit vector.
 */
function tilt(angle, sign) {
    return [Math.sin(angle), 0, sign * Math.cos(angle)]
}

/**
 * Turns a vector around the Z axis.
 * @param {number[]} vector Vector.
 * @param {number} angle Angle.
 * @returns {number[]} Turned vector.
 */
function turn([x, y, z], angle) {
    return [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle), z]
}

/** Writes and measures one face on a revolved line. */
class LineFace {
    #file = new GeneratedStepFaces()
    #line
    #magnitude

    /**
     * Prepares an empty file.
     * @param {RevolvedLine} line Profile.
     * @param {number} [magnitude=1] Length of the vector in the file. The parameter of the line counts such vectors.
     */
    constructor(line, magnitude = 1) {
        this.#line = line
        this.#magnitude = magnitude
    }

    /**
     * Writes the file with its only face.
     * @param {'ring'|'arcs'|'seam'|'patch'} shape Wires: two circles, two divided circles, both circles with a seam, or a part of a turn.
     * @param {boolean} sameSense Direction of the face against the surface.
     * @returns {Uint8Array} STEP bytes.
     */
    write(shape, sameSense) {
        const file = this.#file
        const [low, high] = this.#line.range
        const wires = {
            ring: () => [[this.#arc(low, 0, TAU)], [this.#arc(high, TAU, 0)]],
            arcs: () => [
                [this.#arc(low, 0.4, 2), this.#arc(low, 2, 0.4 + TAU)],
                [this.#arc(high, 0.4 + TAU, 2), this.#arc(high, 2, 0.4)]
            ],
            seam: () => {
                const seam = this.#meridian(0.4)
                return [[this.#arc(low, 0.4, 0.4 + TAU), seam, this.#arc(high, 0.4 + TAU, 0.4), ...GeneratedStepFaces.reverse([seam])]]
            },
            patch: () => [
                [
                    this.#arc(low, 0.4, 1.9),
                    this.#meridian(1.9),
                    this.#arc(high, 1.9, 0.4),
                    ...GeneratedStepFaces.reverse([this.#meridian(0.4)])
                ]
            ]
        }[shape]()
        const axis = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, 1])})`)
        const surface = file.add(`SURFACE_OF_REVOLUTION('',${this.#curve(0)},${axis})`)
        file.face(surface, sameSense ? wires : wires.map(GeneratedStepFaces.reverse), { sameSense })
        return file.bytes()
    }

    /**
     * Measures the face by numerical integration along the line, which is exact around the axis.
     * @param {number} angle Angle between both ends of the face, which start at 0.4.
     * @returns {{area: number, vector: number[], volume: number, border: number}} Area, integral of the normal, a third of the integral of
     *     the position along the normal, and length of the border.
     */
    measure(angle) {
        const { direction, range } = this.#line
        const steps = 2000
        const step = (range[1] - range[0]) / steps
        const [sine, cosine] = [Math.sin(0.4 + angle) - Math.sin(0.4), Math.cos(0.4) - Math.cos(0.4 + angle)]
        const measures = { area: 0, vector: [0, 0, 0], volume: 0, border: 0 }
        for (let index = 0; index < steps; index += 1) {
            const [x, y, z] = this.#place(range[0] + (index + 0.5) * step)
            // Cross product of the tangent around the axis and the direction of the line.
            const normal = [x * direction[2], y * direction[2], -y * direction[1] - x * direction[0]]
            measures.area += Math.hypot(...normal) * angle * step
            measures.volume += ((x * normal[0] + y * normal[1] + z * normal[2]) * angle * step) / 3
            measures.vector[0] += (normal[0] * sine - normal[1] * cosine) * step
            measures.vector[1] += (normal[0] * cosine + normal[1] * sine) * step
            measures.vector[2] += normal[2] * angle * step
        }
        for (const parameter of range) {
            measures.border += angle * Math.hypot(...this.#place(parameter).slice(0, 2))
        }
        measures.border += angle < TAU ? 2 * (range[1] - range[0]) : 0
        return measures
    }

    /**
     * Evaluates the line.
     * @param {number} parameter Distance from the origin of the line.
     * @returns {number[]} XYZ position.
     */
    #place(parameter) {
        return this.#line.origin.map((value, axis) => value + parameter * this.#line.direction[axis])
    }

    /**
     * Writes the line after a turn.
     * @param {number} angle Angle around the axis.
     * @returns {string} Curve reference.
     */
    #curve(angle) {
        const file = this.#file
        const vector = file.add(`VECTOR('',${file.direction(turn(this.#line.direction, angle))},${this.#magnitude.toFixed(3)})`)
        return file.add(`LINE('',${file.point(turn(this.#line.origin, angle))},${vector})`)
    }

    /**
     * Writes the edge along the line.
     * @param {number} angle Angle around the axis.
     * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge} Edge from the first to the last parameter.
     */
    #meridian(angle) {
        const [start, end] = this.#line.range.map((parameter) => turn(this.#place(parameter), angle))
        return this.#file.edge(this.#curve(angle), start, end)
    }

    /**
     * Writes an edge around the axis.
     * @param {number} parameter Parameter of the line.
     * @param {number} from First angle.
     * @param {number} to Last angle.
     * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge} Edge.
     */
    #arc(parameter, from, to) {
        const [start, end] = [from, to].map((angle) => turn(this.#place(parameter), angle))
        const radius = Math.hypot(start[0], start[1])
        const isClosed = Math.abs(to - from) > TAU - 1e-9
        const frame = { axis: [0, 0, Math.sign(to - from)], reference: [start[0] / radius, start[1] / radius, 0] }
        return this.#file.arc([0, 0, start[2]], radius, start, isClosed ? start : end, frame)
    }
}

test('a line around an axis sweeps faces with the right size and side', async () => {
    for (const [name, line] of Object.entries(lines)) {
        for (const [shape, angle] of [
            ['ring', TAU],
            ['arcs', TAU],
            ['seam', TAU],
            ['patch', 1.5]
        ]) {
            for (const [sameSense, magnitude, parameters] of [
                [true, 1, null],
                [false, 2.5, null],
                [true, 2.5, fine],
                [false, 1, fine]
            ]) {
                const face = new LineFace(line, magnitude)
                const mesh = MeshMeasures.ofResult(await ReadStepFile(face.write(shape, sameSense), parameters))
                const expected = face.measure(angle)
                const direction = sameSense ? 1 : -1
                const message = `${name}, ${shape}, ${sameSense}, ${magnitude}: ${JSON.stringify({ parameters, expected, mesh })}`
                const tolerance = 0.02 * expected.area
                assert.ok(Math.abs(mesh.area - expected.area) < tolerance, message)
                assert.ok(Math.abs(mesh.border - expected.border) < 0.02 * expected.border, message)
                assert.ok(mesh.folded < 0.005 * expected.area, message)
                assert.ok(Math.abs(mesh.volume - direction * expected.volume) < 2 * tolerance, message)
                for (const [axis, value] of expected.vector.entries()) {
                    assert.ok(Math.abs(mesh.vector[axis] - direction * value) < tolerance, message)
                }
            }
        }
    }
})
