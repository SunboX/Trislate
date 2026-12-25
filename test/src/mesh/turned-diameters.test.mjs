import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'

const TAU = 2 * Math.PI
const [OUTSIDE, INSIDE, RIM] = [3, 2, 1.2]
const settings = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
const { reverse } = GeneratedStepFaces
/** @type {Record<string, number[]>} Radii of whole bodies away from the axis and along it. */
const bodies = { ball: [2, 2], egg: [2, 3.5], pill: [2.5, 1] }

/**
 * Notation of a bowl between two balls around the origin. Each ball is a whole circle that turns around one of its diameters.
 * @typedef {object} BowlNotation
 * @property {boolean} [isAround=false] Whether the axis of the circles runs through the bowl. By default, it runs along the plane of the
 *     rim.
 * @property {1|-1} [axis=1] Direction of this axis.
 * @property {number} [phase=0] Angle between the start of the circles and the plane across the axis.
 * @property {1|-1} [direction=1] Direction of the circles.
 * @property {boolean[]} [senses=[true, true]] Whether the outside and the inside of the bowl have the direction of their surface.
 * @property {number} [period] Number of turns by which the limits of a trim are moved. Without it, the file has no trims.
 */

/**
 * Writes a bowl. Its outside and its inside each have the rim as their only wire.
 * @param {BowlNotation} notation Notation in the file.
 * @returns {{bytes: Uint8Array, area: number, volume: number}} STEP file with the size of the bowl.
 */
function writeBowl({ isAround = false, axis = 1, phase = 0, direction = 1, senses = [true, true], period }) {
    const file = new GeneratedStepFaces()
    const inward = isAround ? [0, 0, 1] : [1, 0, 0]
    const across = isAround ? [1, 0, 0] : [0, 1, 0]
    const center = inward.map((value) => RIM * value)
    const radii = [OUTSIDE, INSIDE].map((size) => Math.sqrt(size * size - RIM * RIM))
    const rims = radii.map((radius) => {
        const start = center.map((value, index) => value + radius * across[index])
        return [file.arc(center, radius, start, start, { axis: inward, reference: across })]
    })
    /**
     * Writes one of the balls.
     * @param {number} radius Radius of the ball.
     * @param {boolean} isOutward Whether the face means the side of the surface that looks away from the center.
     * @returns {string} Surface reference.
     */
    const turnCircle = (radius, isOutward) => {
        const placement = file.placement([0, 0, 0], [0, -direction, 0], [Math.cos(phase), 0, Math.sin(phase)])
        const line = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, axis])})`)
        const surface = file.add(`SURFACE_OF_REVOLUTION('',${file.add(`CIRCLE('',${placement},${radius}.)`)},${line})`)
        if (period === undefined) {
            return surface
        }
        // The half that runs towards the end of the axis has the outer normal.
        const end = direction * ((axis * Math.PI) / 2 - phase) + period * TAU
        return file.trim(surface, [0, TAU], isOutward ? [end - Math.PI, end] : [end, end + Math.PI])
    }
    file.face(turnCircle(OUTSIDE, senses[0]), [rims[0]], { sameSense: senses[0] })
    file.face(turnCircle(INSIDE, !senses[1]), [reverse(rims[1])], { sameSense: senses[1] })
    const plane = file.plane(
        file.placement(
            center,
            inward.map((value) => -value),
            across
        )
    )
    file.face(plane, [reverse(rims[0]), rims[1]])
    const [outside, inside] = [OUTSIDE, INSIDE].map((size) => (Math.PI * (size - RIM) ** 2 * (2 * size + RIM)) / 3)
    const caps = [OUTSIDE, INSIDE].reduce((sum, size) => sum + TAU * size * (size - RIM), 0)
    return { bytes: file.bytes(), area: caps + Math.PI * (radii[0] ** 2 - radii[1] ** 2), volume: outside - inside }
}

/**
 * Notation of a face that covers a whole body. Its surface turns a whole circle or ellipse around one of its diameters.
 * @typedef {object} WholeNotation
 * @property {1|-1} axis Direction of the axis.
 * @property {1|-1} direction Direction of the curve.
 * @property {boolean} isTurned Whether the curve starts at the other end of its diameter.
 * @property {boolean} sameSense Whether the face has the direction of its surface.
 * @property {'none'|'point'|'seam'} border What the file states about the border: nothing, a point in a tip, or an edge from tip to tip
 *     that the wire runs along and straight back.
 * @property {number} [angle] Angle around the axis of the plane that contains this edge.
 * @property {boolean} [isUpward] Whether the edge follows its curve from the lower tip to the upper one. The other way lies on the other
 *     half.
 */

/**
 * Writes a face that covers a whole body.
 * @param {GeneratedStepFaces} file File under construction.
 * @param {number[]} radii Radii away from the axis and along it.
 * @param {WholeNotation} notation Notation in the file.
 * @returns {void}
 */
function addWhole(file, radii, { axis, direction, isTurned, sameSense, border, angle = 0, isUpward = true }) {
    const isRound = radii[0] === radii[1]
    const [longer, shorter] = [Math.max(...radii), Math.min(...radii)].map((radius) => radius.toFixed(12))
    // An ellipse starts at its longer axis, and a circle anywhere.
    const phase = (isRound ? 0.8 : radii[1] > radii[0] ? TAU / 4 : 0) + (isTurned ? Math.PI : 0)
    /** @type {(turn: number) => string} Writes the curve in a plane through the axis. */
    const writeCurve = (turn) => {
        const reference = [Math.cos(phase) * Math.cos(turn), Math.cos(phase) * Math.sin(turn), Math.sin(phase)]
        const placement = file.placement([0, 0, 0], [direction * Math.sin(turn), -direction * Math.cos(turn), 0], reference)
        return file.add(isRound ? `CIRCLE('',${placement},${longer})` : `ELLIPSE('',${placement},${longer},${shorter})`)
    }
    const line = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, axis])})`)
    const surface = file.add(`SURFACE_OF_REVOLUTION('',${writeCurve(0)},${line})`)
    const tips = [-radii[1], radii[1]].map((height) => [0, 0, height])
    const seam = border === 'seam' ? [file.edge(writeCurve(angle), ...(isUpward ? tips : tips.toReversed()))] : []
    file.face(surface, seam.length ? [[...seam, ...reverse(seam)]] : [], { sameSense, points: border === 'point' ? [tips[0]] : [] })
}

/**
 * Lists all notations of a face that covers a whole body.
 * @returns {WholeNotation[]} Notations.
 */
function listWhole() {
    const borders = [
        { border: 'none' },
        { border: 'point' },
        ...[0, 2].flatMap((angle) => [true, false].map((isUpward) => ({ border: 'seam', angle, isUpward })))
    ]
    return borders.flatMap((border) =>
        Array.from({ length: 16 }, (unused, index) => ({
            ...border,
            axis: index & 1 ? -1 : 1,
            direction: index & 2 ? -1 : 1,
            isTurned: (index & 4) > 0,
            sameSense: (index & 8) === 0
        }))
    )
}

/**
 * Imports a body and checks that it is closed, looks outwards and has the right size.
 * @param {{bytes: Uint8Array, area: number, volume: number}} body STEP file with the size of the body.
 * @param {object} notation Notation in the file.
 * @returns {Promise<void>} Settles after the check.
 */
async function assertBody({ bytes, area, volume }, notation) {
    const mesh = MeshMeasures.ofResult(await ReadStepFile(bytes, settings))
    const message = JSON.stringify({ ...notation, area, volume, mesh })
    assert.equal(mesh.borderSides, 0, message)
    assert.ok(mesh.folded < 1e-3 * area, message)
    assert.ok(Math.abs(mesh.area / area - 1) < 0.02, message)
    assert.ok(Math.abs(mesh.volume / volume - 1) < 0.02, message)
}

/**
 * Measures the surface of a body that turns an ellipse.
 * @param {number[]} radii Radii away from the axis and along it.
 * @returns {number} Area.
 */
function measureArea([across, along]) {
    const count = 2000
    const step = Math.PI / count
    return Array.from({ length: count }, (unused, index) => (index + 0.5) * step).reduce(
        (sum, angle) => sum + TAU * across * Math.sin(angle) * Math.hypot(across * Math.cos(angle), along * Math.sin(angle)) * step,
        0
    )
}

/**
 * Lists all directions in which a file can state the circles and the faces of a bowl.
 * @param {number[]} phases Angles at which the circles start.
 * @returns {BowlNotation[]} Notations of the same bowl.
 */
function listDirections(phases) {
    return phases.flatMap((phase) =>
        [1, -1].flatMap((axis) =>
            [1, -1].flatMap((direction) =>
                [0, 1, 2, 3].map((senses) => ({ phase, axis, direction, senses: [senses % 2 === 0, senses < 2] }))
            )
        )
    )
}

test('the wire of a face shows which side of a circle around its own diameter the face means', async () => {
    for (const notation of listDirections([0, 1, 2.5, Math.PI / 2])) {
        await assertBody(writeBowl(notation), notation)
    }
})

test('a trim shows which side of a circle around its own diameter a face means', async () => {
    for (const isAround of [false, true]) {
        for (const [index, notation] of listDirections([0, 2.5]).entries()) {
            const bowl = { ...notation, isAround, period: (index % 3) - 1 }
            await assertBody(writeBowl(bowl), bowl)
        }
    }
})

for (const [name, radii] of Object.entries(bodies)) {
    const area = measureArea(radii)
    const volume = (2 / 3) * TAU * radii[0] ** 2 * radii[1]

    test(`a face that covers a whole body looks outwards in every notation: ${name}`, async () => {
        for (const notation of listWhole()) {
            const file = new GeneratedStepFaces()
            addWhole(file, radii, notation)
            await assertBody({ bytes: file.bytes(), area, volume }, notation)
        }
    })

    test(`a face around a whole cavity looks into the cavity: ${name}`, async () => {
        const size = 5
        // The solid only turns the finished shell around, so some of the notations are enough.
        for (const notation of listWhole().filter((unused, index) => index % 5 === 0)) {
            const file = new GeneratedStepFaces()
            file.face(file.add(`SPHERICAL_SURFACE('',${file.placement()},${size}.)`), [], { points: [[0, 0, -size]] })
            addWhole(file, radii, notation)
            // The normals of every closed shell lead out of the space inside. The solid turns the shell of a cavity around.
            const solid =
                "CLOSED_SHELL('',($1));\n#9001=CLOSED_SHELL('',($2));\n#9002=ORIENTED_CLOSED_SHELL('',*,#9001,.F.);\n" +
                "$3=BREP_WITH_VOIDS('',$4,(#9002));"
            const shell = /OPEN_SHELL\('',\((#\d+),(#\d+)\)\);\n(#\d+)=SHELL_BASED_SURFACE_MODEL\('',\((#\d+)\)\);/
            const text = new TextDecoder().decode(file.bytes()).replace(shell, solid)
            const bytes = new TextEncoder().encode(text.replace('MANIFOLD_SURFACE_SHAPE', 'ADVANCED_BREP_SHAPE'))
            const outside = { area: 2 * TAU * size ** 2, volume: (2 / 3) * TAU * size ** 3 }
            await assertBody({ bytes, area: outside.area + area, volume: outside.volume - volume }, notation)
        }
    })
}
