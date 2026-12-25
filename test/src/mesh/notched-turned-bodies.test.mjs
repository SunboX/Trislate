import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'

const TAU = 2 * Math.PI
const settings = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }
const { reverse } = GeneratedStepFaces

/**
 * Notation of a body in its file.
 * @typedef {object} BodyNotation
 * @property {number} phase Angle in the plane of the outline at which the turned circle starts.
 * @property {boolean} isTrimmed Whether the turned circle ends in the tips.
 * @property {'none'|'seam'|'point'} [border='none'] What bounds the round face besides the notch: nothing, an edge from tip to tip and
 *     back, or a point in the lower tip.
 * @property {number} [seam=0] Angle around the axis at which the edge from tip to tip lies.
 * @property {{heights: number[], angles: number[]}} [notch] Space between two heights and two angles that is cut out down to the axis.
 * @property {boolean} [isSeamFirst=false] Whether the face states the edge from tip to tip before the notch.
 */

/** @type {Record<string, {center: number, size: number}>} Outlines: distance of the center of the arc from the axis, and its radius. */
const outlines = {
    ball: { center: 0, size: 2 },
    lemon: { center: -1.5, size: 2.5 },
    apple: { center: 1, size: 2 },
    needle: { center: -49.5, size: 50 }
}
const notches = {
    small: { heights: [-0.3, 0.5], angles: [0.4, 0.9] },
    'more than a third of a turn': { heights: [-1.2, 1.3], angles: [1, 3.6] },
    'across the start of the turn': { heights: [0.2, 1], angles: [-0.5, 0.7] },
    'almost a whole turn': { heights: [-0.2, 0.2], angles: [0.2, 5.9] }
}

/**
 * Integrates a function.
 * @param {(value: number) => number} evaluate Function.
 * @param {number} first Lower limit.
 * @param {number} last Upper limit.
 * @returns {number} Integral.
 */
function integrate(evaluate, first, last) {
    const count = 20000
    const step = (last - first) / count
    return Array.from({ length: count }, (unused, index) => evaluate(first + (index + 0.5) * step)).reduce(
        (sum, value) => sum + value * step,
        0
    )
}

/** @type {(point: number[], angle: number) => number[]} Turns a point of the outline, a radius with a height, around the axis. */
const turn = ([radius, height], angle) => [radius * Math.cos(angle), radius * Math.sin(angle), height]

/**
 * Writes a face that turns a curve around the Z axis.
 * @param {GeneratedStepFaces} file File under construction.
 * @param {string} curve Reference of the turned curve.
 * @returns {string} Surface reference.
 */
function writeRevolution(file, curve) {
    return file.add(
        `SURFACE_OF_REVOLUTION('',${curve},${file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, 1])})`)})`
    )
}

/**
 * Writes a body whose round side leads from tip to tip.
 * @param {string} name Outline.
 * @param {BodyNotation} notation Notation in the file.
 * @returns {{bytes: Uint8Array, volume: number}} STEP file with the volume of the body.
 */
function writeBody(name, { phase, isTrimmed, border = 'none', seam = 0, notch, isSeamFirst = false }) {
    const { center, size } = outlines[name]
    const file = new GeneratedStepFaces()
    const tip = Math.sqrt(size ** 2 - center ** 2)
    /** @type {(height: number) => number} Distance of the outline from the axis. */
    const locate = (height) => center + Math.sqrt(size ** 2 - height ** 2)
    /** @type {(angle: number) => string} Writes the whole circle that leads upwards on the outside. */
    const writeCircle = (angle) => {
        const inward = [Math.sin(angle), -Math.cos(angle), 0]
        const reference = turn([Math.cos(phase), Math.sin(phase)], angle)
        return file.add(`CIRCLE('',${file.placement(turn([center, 0], angle), inward, reference)},${size.toFixed(12)})`)
    }
    let outline = writeCircle(0)
    if (isTrimmed) {
        const limits = [-tip, tip].map((height) => `(PARAMETER_VALUE(${(Math.atan2(height, -center) - phase).toFixed(15)}))`)
        outline = file.add(`TRIMMED_CURVE('',${outline},${limits},.T.,.PARAMETER.)`)
    }
    const surface = writeRevolution(file, outline)
    const tips = [-tip, tip].map((height) => [0, 0, height])
    const slit = border === 'seam' ? [file.edge(writeCircle(seam), ...tips)] : []
    const wires = slit.length ? [[...slit, ...reverse(slit)]] : []
    // Outside of the tips, the outline of an apple encloses a ring around each dimple.
    const dimples = center > 0 ? 8 * Math.PI * center * integrate((height) => Math.sqrt(size ** 2 - height ** 2), tip, size) : 0
    let volume = dimples + (TAU / 2) * integrate((height) => locate(height) ** 2, -tip, tip)
    if (notch) {
        const { heights, angles } = notch
        const middles = heights.map((height) => [0, 0, height])
        const corners = heights.map((height) => angles.map((angle) => turn([locate(height), height], angle)))
        const [low, high] = heights.map((height, level) => file.arc(middles[level], locate(height), ...corners[level]))
        const sides = angles.map((angle, index) => file.edge(writeCircle(angle), corners[0][index], corners[1][index]))
        const spokes = corners.map((points, level) => points.map((point) => file.line(middles[level], point)))
        const axis = file.line(...middles)
        // The floor, the ceiling and both walls look into the notch.
        file.face(file.plane(file.placement(middles[0])), [[spokes[0][0], low, ...reverse([spokes[0][1]])]])
        file.face(file.plane(file.placement(middles[1], [0, 0, -1])), [[spokes[1][1], ...reverse([spokes[1][0], high])]])
        for (const [index, angle] of angles.entries()) {
            const wire = [axis, spokes[1][index], ...reverse([spokes[0][index], sides[index]])]
            const inside = [-Math.sin(angle), Math.cos(angle), 0].map((value) => (index === 0 ? value : -value))
            file.face(file.plane(file.placement([0, 0, 0], inside, [0, 0, 1])), [index === 0 ? wire : reverse(wire)])
        }
        const hole = [sides[0], high, ...reverse([low, sides[1]])]
        wires.splice(isSeamFirst ? 1 : 0, 0, hole)
        volume -= ((angles[1] - angles[0]) / 2) * integrate((height) => locate(height) ** 2, ...heights)
    }
    file.face(surface, wires, { points: border === 'point' ? [tips[0]] : [] })
    return { bytes: file.bytes(), volume }
}

/**
 * Imports a body and checks that it is closed, looks outwards and has the right volume.
 * @param {{bytes: Uint8Array, volume: number}} body STEP file with the volume of the body.
 * @param {string} name Name of the case.
 * @returns {Promise<void>}
 */
async function assertClosed({ bytes, volume }, name) {
    const result = await ReadStepFile(bytes, settings)
    const mesh = MeshMeasures.ofResult(result)
    const triangles = result.meshes.reduce((sum, { index }) => sum + index.array.length / 3, 0)
    const message = `${name}: ${JSON.stringify({ volume, triangles, mesh })}`
    assert.equal(mesh.borderSides, 0, message)
    assert.ok(Math.abs(mesh.volume / volume - 1) < 0.04, message)
    // A slender body has the most, about fifteen thousand. A face whose division never ends has millions.
    assert.ok(triangles < 30000, message)
}

for (const name of ['ball', 'lemon', 'apple']) {
    test(`a body from tip to tip keeps its round side around a notch: ${name}`, async () => {
        for (const [place, notch] of Object.entries(notches)) {
            for (const phase of [0, 2.5, 5.5]) {
                // A whole circle around its own diameter passes every place twice. Without an edge from tip to tip, the notch would count
                // as the outer border of the face.
                const cases = [
                    { phase, notch, isTrimmed: name === 'ball' },
                    { phase, notch, isTrimmed: false, border: 'seam', isSeamFirst: true },
                    { phase, notch, isTrimmed: false, border: 'seam' }
                ]
                for (const notation of cases) {
                    const seam = (notch.angles[0] + notch.angles[1]) / 2 + Math.PI
                    await assertClosed(writeBody(name, { ...notation, seam }), `${place} ${JSON.stringify(notation)}`)
                }
            }
        }
    })
}

for (const name of Object.keys(outlines)) {
    test(`a whole body from tip to tip is closed, however its file bounds its only face: ${name}`, async () => {
        for (const [phase, seam] of [
            [0, 0],
            [1, 2],
            [4, 5]
        ]) {
            for (const isTrimmed of [true, false]) {
                for (const border of ['seam', 'point', 'none']) {
                    // Without its tips, a circle beside the axis turns into a surface that crosses itself.
                    if (isTrimmed || border === 'seam' || outlines[name].center === 0) {
                        const notation = { phase, seam, isTrimmed, border }
                        await assertClosed(writeBody(name, notation), JSON.stringify(notation))
                    }
                }
            }
        }
    })
}

test('a whole body whose outline is one spline from tip to tip is closed', async () => {
    const weight = Math.SQRT1_2.toFixed(15)
    for (const [length, radius] of [
        [3.5, 2],
        [1, 2.5],
        [6, 0.5]
    ]) {
        for (const border of ['seam', 'point', 'none']) {
            const file = new GeneratedStepFaces()
            /** @type {(angle: number) => string} Writes half an ellipse as a rational spline of the degree 2. */
            const writeSpline = (angle) => {
                const poles = [
                    [0, -length],
                    [radius, -length],
                    [radius, 0],
                    [radius, length],
                    [0, length]
                ].map((point) => file.point(turn(point, angle)))
                return file.add(
                    `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${poles}),.UNSPECIFIED.,.F.,.F.)` +
                        'B_SPLINE_CURVE_WITH_KNOTS((3,2,3),(0.,0.5,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()' +
                        `RATIONAL_B_SPLINE_CURVE((1.,${weight},1.,${weight},1.))REPRESENTATION_ITEM(''))`
                )
            }
            const surface = writeRevolution(file, writeSpline(0))
            const tips = [-length, length].map((height) => [0, 0, height])
            const seam = border === 'seam' ? file.edge(writeSpline(2), ...tips) : null
            file.face(surface, seam ? [[seam, ...reverse([seam])]] : [], { points: border === 'point' ? [tips[0]] : [] })
            const volume = (4 / 3) * Math.PI * radius ** 2 * length
            await assertClosed({ bytes: file.bytes(), volume }, JSON.stringify({ length, radius, border }))
        }
    }
})
