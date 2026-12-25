import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'

const TAU = 2 * Math.PI
const HEIGHT = 3
const settings = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
const { reverse } = GeneratedStepFaces

/**
 * Column with a round side that is the extrusion of a circle or an ellipse.
 * @typedef {object} Column
 * @property {number[]} radii Radii along X and Y. Equal ones belong to a circle.
 * @property {number} start Angle on the curve at which the round side starts.
 * @property {number} sweep Angle of the round side. Two plane sides that meet in the middle close a part of a turn.
 * @property {number} [phase=0] Direction in which the parameter of a circle starts.
 * @property {boolean} isTrimmed Whether the extruded curve ends where the round side ends.
 * @property {1|-1} direction Direction of the extrusion along the axis.
 * @property {number[]} [slant=[0, 0]] Way along X and Y for each millimetre of the height.
 * @property {boolean} [hasSeam=false] Whether an edge along the extrusion closes a whole turn.
 */

/** @type {{radii: number[], phase?: number}[]} Cross sections. The parameter of an ellipse always starts at its longer axis. */
const sections = [{ radii: [2, 2] }, { radii: [2, 2], phase: 4 }, { radii: [2.5, 1] }]
/** @type {{isTrimmed: boolean, direction: 1|-1}[]} Notations of the same surface. */
const notations = [true, false].flatMap((isTrimmed) => [
    { isTrimmed, direction: 1 },
    { isTrimmed, direction: -1 }
])

/**
 * Computes the normal of a plane.
 * @param {number[]} first First direction in the plane.
 * @param {number[]} second Second direction in the plane.
 * @returns {number[]} Unit vector.
 */
function crossUnit(first, second) {
    const cross = [0, 1, 2].map((axis) => {
        const [next, last] = [(axis + 1) % 3, (axis + 2) % 3]
        return first[next] * second[last] - first[last] * second[next]
    })
    return cross.map((value) => value / Math.hypot(...cross))
}

/**
 * Writes a column.
 * @param {Column} column Shape and notation.
 * @returns {Uint8Array} STEP file.
 */
function writeColumn({ radii, start, sweep, phase = 0, isTrimmed, direction, slant = [0, 0], hasSeam = false }) {
    const file = new GeneratedStepFaces()
    const up = [...slant, 1]
    /** @type {(point: number[], z: number) => number[]} Moves a point of the cross section to a height. */
    const place = ([x, y], z) => [x + slant[0] * z, y + slant[1] * z, z]
    /** @type {(z: number) => string} Writes the whole curve at a height. */
    const writeCurve = (z) => {
        const placement = file.placement(place([0, 0], z), [0, 0, 1], [Math.cos(phase), Math.sin(phase), 0])
        const sizes = radii.map((radius) => radius.toFixed(6))
        return file.add(radii[0] === radii[1] ? `CIRCLE('',${placement},${sizes[0]})` : `ELLIPSE('',${placement},${sizes})`)
    }
    const isWhole = sweep === TAU
    const ends = [start, isWhole ? start : start + sweep].map((angle) => [radii[0] * Math.cos(angle), radii[1] * Math.sin(angle)])
    const [low, high] = [0, HEIGHT].map((z) => file.edge(writeCurve(z), ...ends.map((end) => place(end, z))))
    /** @type {(point: number[]) => import('../helpers/generated-step-faces.mjs').DirectedEdge} Writes an edge along the extrusion. */
    const rise = (point) => file.line(place(point, 0), place(point, HEIGHT))

    let profile = writeCurve(0)
    if (isTrimmed) {
        const first = (((start - phase) % TAU) + TAU) % TAU
        const limits = [first, first + sweep].map((value) => `(PARAMETER_VALUE(${value.toFixed(15)}))`)
        profile = file.add(`TRIMMED_CURVE('',${profile},${limits},.T.,.PARAMETER.)`)
    }
    const length = Math.hypot(...up)
    const vector = file.add(`VECTOR('',${file.direction(up.map((value) => (direction * value) / length))},1.)`)
    const surface = file.add(`SURFACE_OF_LINEAR_EXTRUSION('',${profile},${vector})`)
    const [floor, ceiling] = [-1, 1].map((axis) => file.plane(file.placement([0, 0, axis < 0 ? 0 : HEIGHT], [0, 0, axis])))
    const orientation = { sameSense: direction > 0 }

    if (isWhole) {
        const seam = hasSeam ? rise(ends[0]) : null
        file.face(surface, seam ? [[low, seam, ...reverse([seam, high])]] : [[low], reverse([high])], orientation)
        file.face(floor, [reverse([low])])
        file.face(ceiling, [[high]])
        return file.bytes()
    }
    const [first, last, middle] = [...ends, [0, 0]].map(rise)
    const [spokes, upperSpokes] = [0, HEIGHT].map((z) => ends.map((end) => file.line(place([0, 0], z), place(end, z))))
    file.face(surface, [[low, last, ...reverse([first, high])]], orientation)
    file.face(floor, [reverse([spokes[0], low, ...reverse([spokes[1]])])])
    file.face(ceiling, [[upperSpokes[0], high, ...reverse([upperSpokes[1]])]])
    const sides = [
        [spokes[0], first, ...reverse([middle, upperSpokes[0]])],
        reverse([spokes[1], last, ...reverse([middle, upperSpokes[1]])])
    ]
    for (const [index, [x, y]] of ends.entries()) {
        const outside = crossUnit([x, y, 0], up).map((value) => (index === 0 ? value : -value))
        file.face(file.plane(file.placement([0, 0, 0], outside, crossUnit(up, outside))), [sides[index]])
    }
    return file.bytes()
}

/**
 * Imports a column and checks that it is closed, looks outwards and has the right volume.
 * @param {Column} column Shape and notation.
 * @returns {Promise<void>}
 */
async function assertClosedColumn(column) {
    const mesh = MeshMeasures.ofResult(await ReadStepFile(writeColumn(column), settings))
    const volume = (column.radii[0] * column.radii[1] * column.sweep * HEIGHT) / 2
    const message = JSON.stringify({ ...column, volume, mesh })
    assert.equal(mesh.borderSides, 0, message)
    assert.ok(Math.abs(mesh.volume / volume - 1) < 0.03, message)
}

for (const section of sections) {
    const name = `${section.radii[0] === section.radii[1] ? 'a circle' : 'an ellipse'}${section.phase ? ' that starts elsewhere' : ''}`

    test(`the extrusion of ${name} is closed, whichever part of a turn a face covers`, async () => {
        for (const notation of notations) {
            for (const start of [0, 2, 4.8]) {
                // An arc of more than half a turn has points for which the opposite angle is closer to a limit of the arc.
                for (const sweep of [1.6, 4.6, 6]) {
                    await assertClosedColumn({ ...section, ...notation, start, sweep, slant: [0.3, -0.2] })
                }
            }
        }
    })

    test(`the extrusion of ${name} is closed after a whole turn, with a seam and without one`, async () => {
        for (const notation of notations) {
            for (const start of [0, 2, 4.8]) {
                for (const slant of [
                    [0, 0],
                    [0.3, -0.2]
                ]) {
                    await assertClosedColumn({ ...section, ...notation, start, sweep: TAU, slant, hasSeam: true })
                    await assertClosedColumn({ ...section, ...notation, start, sweep: TAU, slant })
                }
            }
        }
    })
}
