import assert from 'node:assert/strict'
import test from 'node:test'

import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { describeLineNotch } from '../../../src/brep/pcurves/straight-pcurve-notch.mjs'
import { PlanarAnalyticPcurve } from '../../../src/brep/planar/geometry/analytic-pcurve.mjs'
import { healPlanarLineNotches } from '../../../src/brep/planar/healing/line-notches.mjs'
import { transferPlanarFaceWires } from '../../../src/brep/planar/wires/wire-transfer.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'

/**
 * Builds one planar face with a single wire before any wire repair.
 * @param {number[][]} points XYZ vertices in document units.
 * @param {object} [options={}] Options of `createPlanarWireFixture`.
 * @returns {object[]} Transferred faces.
 */
function createFaces(points, options = {}) {
    const { bytes } = createPlanarWireFixture(points, [[...points.keys()]], options)
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const { representation } = SemanticDocumentBuilder.build(document).roots[0]
    return PlanarTopology.build(document, representation, { fixPlanarIntersections: false }).faces
}

/**
 * Searches the transferred wires for a notch that cuts the longer line in its interior.
 * @param {object} face Transferred planar face.
 * @param {{lengthUnitScale: number, modelPrecision: number}} settings Transfer settings.
 * @param {number} tolerance Wire repair tolerance in working units.
 * @returns {boolean} Whether any joint has such a notch.
 */
function hasNotch(face, settings, tolerance) {
    return transferPlanarFaceWires(face, settings).some((wire) =>
        wire.some((second, index) => {
            const first = wire.at(index - 1)
            const notch = describeLineNotch(first, second, tolerance)
            return notch !== null && (notch.shortSecond ? first : second).range.every((value) => Math.abs(value - notch.parameter) > 1e-9)
        })
    )
}

/**
 * Creates a reproducible source of random numbers.
 * @param {number} seed Positive integer that selects the sequence.
 * @returns {function(number, number): number} Function that returns the next number between its two arguments.
 */
function createRandom(seed) {
    let state = seed
    return (low, high) => {
        state = (state * 48271) % 0x7fffffff
        return low + ((high - low) * state) / 0x7fffffff
    }
}

test('a line that partly retraces its neighbour is removed from the wire', () => {
    const settings = { lengthUnitScale: 1, modelPrecision: 1e-7 }
    const points = [
        [0, 0, 0],
        [10, 0, 0],
        [7, 0, 0],
        [7, 8, 0],
        [0, 8, 0]
    ]
    for (const options of [{}, { reverseLineCurves: true }, { boundSameSense: false }, { faceSameSense: false }, { faceted: true }]) {
        const faces = createFaces(points, options)
        const [healed] = healPlanarLineNotches(faces, settings)
        assert.notEqual(healed, faces[0], JSON.stringify(options))
        const vertices = healed.bounds[0].edges.map((edge) => edge.start.map((value) => Math.round(value * 1e9) / 1e9 + 0))
        assert.deepEqual(
            vertices.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]),
            [
                [0, 0, 0],
                [0, 8, 0],
                [7, 0, 0],
                [7, 8, 0]
            ],
            JSON.stringify(options)
        )
        assert.equal(hasNotch(healed, settings, 1e-7), false)
    }
})

test('the line directions rule out only joints without a notch', () => {
    const random = createRandom(20)
    const found = []
    let clean = 0
    for (let count = 0; count < 900; count += 1) {
        const heading = random(0, 2 * Math.PI)
        // The repair accepts up to 0.1 rad and only lines that nearly lie in the plane.
        const angle = random(-0.13, 0.13) * (random(0, 1) < 0.2 ? 1e-6 : 1)
        const tilt = [0, 1e-8, 4e-4, 4.6e-4, 0.02][Math.floor(random(0, 5))]
        const long = random(1, 20)
        const short = long * random(0.02, 0.9)
        const start = [long * Math.cos(heading), long * Math.sin(heading), 0]
        const end = [short * Math.cos(heading + angle), short * Math.sin(heading + angle), short * tilt]
        const corners = [start, [0, 0, 0], end, [30 * Math.cos(heading + 2), 30 * Math.sin(heading + 2), 0]]
        const ordered = random(0, 1) < 0.5 ? corners : corners.toReversed()
        const first = Math.floor(random(0, 4))
        const scale = random(0, 1) < 0.5 ? 1 : 25.4
        const options = {
            millimetersPerUnit: scale,
            lineVectorMagnitude: random(0.1, 9),
            reverseLineCurves: random(0, 1) < 0.5,
            boundSameSense: random(0, 1) < 0.5,
            faceSameSense: random(0, 1) < 0.5,
            faceted: random(0, 1) < 0.1
        }
        const faces = createFaces([...ordered.slice(first), ...ordered.slice(0, first)], options)
        const settings = { lengthUnitScale: scale, modelPrecision: 1e-7 }
        const tolerance = Math.max(1e-7, short * scale * random(0, 0.15))
        const expected = hasNotch(faces[0], settings, tolerance)
        const healed = healPlanarLineNotches(faces, { ...settings, wireFixToleranceState: { minimumTolerance: tolerance } })
        assert.equal(healed !== faces, expected, JSON.stringify({ count, angle, tilt, options }))
        if (expected) {
            found.push({ angle: Math.abs(angle), tilt })
        } else {
            clean += 1
        }
    }
    assert.ok(found.length > 150 && clean > 150, `${found.length} notches, ${clean} other joints`)
    // The sample reaches both limits of the repair.
    assert.ok(found.some(({ angle }) => angle > 0.095))
    assert.ok(found.some(({ tilt }) => tilt === 4e-4))
})

test('a wire without retracing lines is not transferred for the notch repair', (t) => {
    const settings = { lengthUnitScale: 1, modelPrecision: 1e-7 }
    const project = t.mock.method(PlanarAnalyticPcurve, 'buildPlanarAnalyticPcurve')
    const corners = [
        [0, 0, 0],
        [10, 0, 0],
        [10, 8, 0],
        [0, 8, 0]
    ]
    const faces = createFaces(corners)
    project.mock.resetCalls()
    assert.equal(healPlanarLineNotches(faces, settings), faces)
    assert.equal(project.mock.callCount(), 0)
    // An acute corner can be a notch, so the repair has to look at the projected lines.
    const acute = createFaces([
        [0, 0, 0],
        [10, 0, 0],
        [1, 0.8, 0]
    ])
    project.mock.resetCalls()
    assert.equal(healPlanarLineNotches(acute, settings), acute)
    assert.equal(project.mock.callCount(), 3)
})
