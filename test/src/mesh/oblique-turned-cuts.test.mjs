import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'

const TAU = 2 * Math.PI
const HEIGHT = 3
/** Slope of the plane that cuts the top, along X and Y. It crosses the axis at the height above. */
const SLOPE = [0.45, 0.2]
const settings = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
const { reverse } = GeneratedStepFaces

/**
 * Outline of a turned body above the plane Z = 0.
 * @typedef {object} Outline
 * @property {(z: number) => number} radius Distance from the axis at a height.
 * @property {number[]} [arc] Distance of the center from the axis, height of the center and radius of an outline that is a circle.
 * @property {1|-1} [family] Direction in which a straight line passes the axis at a distance. It sweeps a waisted surface that contains a
 *     second family of straight lines.
 */

/**
 * Describes an arc.
 * @param {number} center Distance of the center from the axis.
 * @param {number} height Height of the center.
 * @param {number} size Radius of the circle.
 * @returns {Outline} Part of the circle that is further from the axis than its center.
 */
const arc = (center, height, size) => ({ radius: (z) => center + Math.sqrt(size ** 2 - (z - height) ** 2), arc: [center, height, size] })

/** @type {Record<string, Outline>} */
const outlines = {
    cylinder: { radius: () => 2 },
    'cone that narrows': { radius: (z) => 2.2 - 0.35 * z },
    'cone that widens': { radius: (z) => 1 + 0.4 * z },
    ball: arc(0, 1, 2.9),
    barrel: arc(-1, 1.5, 3.2),
    bulge: arc(1, 1.5, 2.5),
    'waist of lines to the right': { radius: (z) => Math.hypot(1.5, 0.5 * z), family: 1 },
    'waist of lines to the left': { radius: (z) => Math.hypot(1.5, 0.5 * z), family: -1 }
}

/** @type {(values: number[]) => number[]} Scales a vector to the length 1. */
const unit = (values) => values.map((value) => value / Math.hypot(...values))
/** @type {(first: number[], second: number[]) => number[]} Leads from the first point to the second one. */
const between = (first, second) => second.map((value, axis) => value - first[axis])

/** Writes turned bodies with a flat bottom and an oblique flat top. The rim of the top is neither a ring nor a part of the outline. */
class ObliqueBody {
    #file = new GeneratedStepFaces()
    #outline

    /**
     * Builds a body.
     * @param {Outline} outline Shape of the round side.
     * @param {object} notation Notation in the file.
     * @param {number} notation.start Angle at which the round side starts.
     * @param {number} notation.sweep Angle of the round side. Two plane sides that meet in the axis close a part of a turn.
     * @param {number} notation.turn Angle at which the turned curve lies.
     * @param {1|-1} notation.direction Direction of the turned curve along the axis.
     * @param {boolean} notation.isSpline Whether the rim of the top is a spline instead of a circle or an ellipse.
     * @returns {{bytes: Uint8Array, volume: number}} STEP file with the volume of the body.
     */
    static build(outline, notation) {
        const body = new ObliqueBody(outline)
        body.#write(notation)
        return { bytes: body.#file.bytes(), volume: body.#measure(notation) }
    }

    /**
     * Starts an empty file.
     * @param {Outline} outline Shape of the round side.
     */
    constructor(outline) {
        this.#outline = outline
    }

    /**
     * Writes all faces.
     * @param {object} notation Notation in the file, as in `build`.
     * @returns {void}
     */
    #write({ start, sweep, turn, direction, isSpline }) {
        const file = this.#file
        const isWhole = sweep === TAU
        const angles = [start, isWhole ? start : start + sweep]
        const feet = angles.map((angle) => this.#locate(angle, 0))
        const tops = angles.map((angle) => (this.#outline.family ? this.#followLine(angle) : this.#locateRim(angle)))
        // A line that passes the axis at a distance reaches the top at another angle.
        const first = Math.atan2(tops[0][1], tops[0][0])
        const bottom = file.arc([0, 0, 0], this.#outline.radius(0), ...feet)
        const rim = isSpline
            ? file.edge(
                  file.interpolated((angle) => this.#locateRim(angle), first, first + sweep, 24),
                  ...tops
              )
            : file.edge(this.#writeRimCurve(), ...tops)
        const sides = angles.slice(0, isWhole ? 1 : 2).map((angle, index) => this.#writeSideEdge(angle, feet[index], tops[index]))

        const axis = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, 1])})`)
        const surface = file.add(`SURFACE_OF_REVOLUTION('',${this.#writeOutline(turn, direction)},${axis})`)
        file.face(surface, [[bottom, sides.at(-1), ...reverse([sides[0], rim])]], { sameSense: direction > 0 })

        const floor = file.plane(file.placement([0, 0, 0], [0, 0, -1]))
        const ceiling = file.plane(file.placement([0, 0, HEIGHT], unit([-SLOPE[0], -SLOPE[1], 1]), unit([1, 0, SLOPE[0]])))
        if (isWhole) {
            file.face(floor, [reverse([bottom])])
            file.face(ceiling, [[rim]])
            return
        }
        const ends = [
            [0, 0, 0],
            [0, 0, HEIGHT]
        ]
        const middle = file.line(...ends)
        const [spokes, upperSpokes] = [feet, tops].map((points, level) => points.map((point) => file.line(ends[level], point)))
        file.face(floor, [reverse([spokes[0], bottom, ...reverse([spokes[1]])])])
        file.face(ceiling, [[upperSpokes[0], rim, ...reverse([upperSpokes[1]])]])
        for (const [index, angle] of angles.entries()) {
            const wire = [spokes[index], sides[index], ...reverse([middle, upperSpokes[index]])]
            const outside = [Math.sin(angle), -Math.cos(angle), 0].map((value) => (index === 0 ? value : -value))
            file.face(file.plane(file.placement([0, 0, 0], outside, [0, 0, 1])), [index === 0 ? wire : reverse(wire)])
        }
    }

    /**
     * Places a point of the round side.
     * @param {number} angle Angle around the axis.
     * @param {number} z Height.
     * @returns {number[]} XYZ position.
     */
    #locate(angle, z) {
        const radius = this.#outline.radius(z)
        return [radius * Math.cos(angle), radius * Math.sin(angle), z]
    }

    /**
     * Finds the point in which the round side meets the plane of the top.
     * @param {number} angle Angle around the axis.
     * @returns {number[]} XYZ position.
     */
    #locateRim(angle) {
        const rise = SLOPE[0] * Math.cos(angle) + SLOPE[1] * Math.sin(angle)
        const [, height, size] = this.#outline.arc ?? [0, 0, 6]
        let [low, high] = [0, height + size]
        for (let step = 0; step < 60; step += 1) {
            const middle = (low + high) / 2
            if (HEIGHT + this.#outline.radius(middle) * rise > middle) {
                low = middle
            } else {
                high = middle
            }
        }
        return this.#locate(angle, low)
    }

    /**
     * Describes the straight line of a waist that starts at the bottom.
     * @param {number} angle Angle of its start.
     * @returns {{foot: number[], along: number[]}} Start and unit direction.
     */
    #describeLine(angle) {
        const lean = 0.5 * this.#outline.family
        return { foot: this.#locate(angle, 0), along: unit([-lean * Math.sin(angle), lean * Math.cos(angle), 1]) }
    }

    /**
     * Follows the straight line of a waist to the plane of the top.
     * @param {number} angle Angle of its start.
     * @returns {number[]} XYZ position.
     */
    #followLine(angle) {
        const { foot, along } = this.#describeLine(angle)
        /** @type {(vector: number[]) => number} Rise of the plane along a vector. */
        const rise = ([x, y]) => SLOPE[0] * x + SLOPE[1] * y
        const way = (HEIGHT + rise(foot)) / (along[2] - rise(along))
        return foot.map((value, axis) => value + way * along[axis])
    }

    /**
     * Writes the edge along the outline.
     * @param {number} angle Angle around the axis.
     * @param {number[]} foot Point at the bottom.
     * @param {number[]} top Point at the top.
     * @returns {import('../helpers/generated-step-faces.mjs').DirectedEdge} Edge that leads upwards.
     */
    #writeSideEdge(angle, foot, top) {
        return this.#outline.arc ? this.#file.edge(this.#writeOutline(angle, 1), foot, top) : this.#file.line(foot, top)
    }

    /**
     * Writes the outline as a whole line or circle.
     * @param {number} angle Angle around the axis.
     * @param {1|-1} direction Direction of the curve along the axis.
     * @returns {string} Curve reference.
     */
    #writeOutline(angle, direction) {
        const file = this.#file
        if (this.#outline.arc) {
            const [center, height, size] = this.#outline.arc
            const [x, y] = [Math.cos(angle), Math.sin(angle)]
            return file.add(
                `CIRCLE('',${file.placement([center * x, center * y, height], [direction * y, -direction * x, 0], [x, y, 0])},${size})`
            )
        }
        const { foot, along } = this.#outline.family
            ? this.#describeLine(angle)
            : { foot: this.#locate(angle, 0), along: unit(between(this.#locate(angle, 0), this.#locate(angle, 1))) }
        return file.add(
            `LINE('',${file.point(foot)},${file.add(`VECTOR('',${file.direction(along.map((value) => direction * value))},1.)`)})`
        )
    }

    /**
     * Writes the circle or the ellipse in which the plane of the top cuts a ball, a cylinder, a cone or a waist.
     * @returns {string} Curve reference.
     */
    #writeRimCurve() {
        const uphill = Math.atan2(SLOPE[1], SLOPE[0])
        const [high, low] = [uphill, uphill + Math.PI].map((angle) => this.#locateRim(angle))
        const center = high.map((value, axis) => (value + low[axis]) / 2)
        const long = Math.hypot(...between(center, high))
        const placement = this.#file.placement(center, unit([-SLOPE[0], -SLOPE[1], 1]), unit(between(center, high)))
        if (this.#outline.arc) {
            return this.#file.add(`CIRCLE('',${placement},${long.toFixed(12)})`)
        }
        // Through the center and across the slope, the plane is as wide as the round side there.
        const across = Math.sqrt(this.#outline.radius(center[2]) ** 2 - center[0] ** 2 - center[1] ** 2)
        return this.#file.add(`ELLIPSE('',${placement},${long.toFixed(12)},${across.toFixed(12)})`)
    }

    /**
     * Measures the body between the bottom and the top.
     * @param {{start: number, sweep: number}} notation Angles of the round side.
     * @returns {number} Volume.
     */
    #measure({ start, sweep }) {
        const count = 200
        let volume = 0
        for (let index = 0; index < count; index += 1) {
            const angle = start + ((index + 0.5) / count) * sweep
            const [x, y, z] = this.#locateRim(angle)
            const rise = SLOPE[0] * Math.cos(angle) + SLOPE[1] * Math.sin(angle)
            // The thin wedge at this angle ends at the outline, less the part above the plane or with the part below it.
            let wedge = (-rise * Math.hypot(x, y) ** 3) / 6
            for (let step = 0; step < count; step += 1) {
                wedge += ((this.#outline.radius(((step + 0.5) / count) * z) ** 2 / 2) * z) / count
            }
            volume += (wedge * sweep) / count
        }
        return volume
    }
}

/**
 * Imports a body and checks that it is closed, looks outwards and has the right volume.
 * @param {string} name Outline.
 * @param {object} notation Notation in the file.
 * @returns {Promise<number>} Number of triangles.
 */
async function importBody(name, notation) {
    const { bytes, volume } = ObliqueBody.build(outlines[name], notation)
    const result = await ReadStepFile(bytes, settings)
    const mesh = MeshMeasures.ofResult(result)
    const message = `${name}: ${JSON.stringify({ ...notation, volume, mesh })}`
    assert.equal(mesh.borderSides, 0, message)
    assert.ok(Math.abs(mesh.volume / volume - 1) < 0.03, message)
    return result.meshes.reduce((sum, { index }) => sum + index.array.length / 3, 0)
}

for (const name of Object.keys(outlines)) {
    // Only a plane that cuts a line, a ball or a waist leaves a circle or an ellipse.
    const rims = outlines[name].arc && outlines[name].arc[0] !== 0 ? [true] : [false, true]
    // A plane side through the axis does not contain the straight lines of a waist.
    const parts = [
        { start: 0, sweep: TAU },
        { start: 0.7, sweep: TAU },
        ...(outlines[name].family
            ? []
            : [
                  { start: 0.4, sweep: 1.3 },
                  { start: -0.8, sweep: 1.7 },
                  { start: 1, sweep: 4.6 },
                  { start: -2, sweep: 4.6 }
              ])
    ]

    test(`a turned body with an oblique cut is closed, wherever its rim crosses the start of the turn: ${name}`, async () => {
        for (const part of parts) {
            for (const isSpline of rims) {
                for (const [turn, direction] of [
                    [0, 1],
                    [2, 1],
                    [2, -1]
                ]) {
                    const triangles = await importBody(name, { ...part, turn, direction, isSpline })
                    // About three thousand are enough. A face whose division never ends has millions.
                    assert.ok(triangles < 10000, `${name}: ${JSON.stringify({ ...part, turn, direction, isSpline, triangles })}`)
                }
            }
        }
    })
}
