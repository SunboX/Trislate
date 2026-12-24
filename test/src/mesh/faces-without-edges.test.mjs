import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { MeshMeasures } from '../helpers/mesh-measures.mjs'
import { RevolvedPatch } from '../helpers/revolved-patch.mjs'

const TAU = 2 * Math.PI
const fine = { linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.2 }

/**
 * A surface around the Z axis and the part of it that a trim leaves.
 * @typedef {object} Basis
 * @property {RevolvedPatch} patch Measures of the surface.
 * @property {string} surface Surface reference.
 * @property {number[]} range First and last profile parameter of the part.
 * @property {number[]} [limits] The same range in the second parameter of the surface, when it is not the profile parameter.
 * @property {boolean} [isAngular] Whether the second parameter is an angle.
 * @property {number[]} [whole] Profile parameters of the whole surface when it has no border.
 */

/**
 * Describes the surface that a straight profile sweeps.
 * @param {number[]} start Radius and height at parameter 0.
 * @param {number[]} end Radius and height of a second point.
 * @returns {(file: GeneratedStepFaces) => Basis} Writer.
 */
function sweepLine(start, end) {
    return (file) => {
        const patch = RevolvedPatch.straight(file, start, end)
        return { patch, surface: patch.revolution(), range: [0.4, 1.9] }
    }
}

/** @type {Record<string, (file: GeneratedStepFaces) => Basis>} */
const bases = {
    cylinder: (file) => ({
        patch: RevolvedPatch.straight(file, [2, 0], [2, 1]),
        surface: file.add(`CYLINDRICAL_SURFACE('',${file.placement()},2.)`),
        range: [0.4, 3.1]
    }),
    cone: (file) => ({
        patch: RevolvedPatch.straight(file, [2, 0], [2 + Math.tan(0.4), 1]),
        surface: file.add(`CONICAL_SURFACE('',${file.placement()},2.,0.4)`),
        range: [0.5, 2],
        // STEP measures the second parameter of a cone along the axis.
        limits: [0.5 * Math.cos(0.4), 2 * Math.cos(0.4)]
    }),
    sphere: (file) => ({
        patch: RevolvedPatch.circular(file, 0, 3),
        surface: file.add(`SPHERICAL_SURFACE('',${file.placement()},3.)`),
        range: [-0.7, 1.1],
        isAngular: true,
        whole: [-Math.PI / 2, Math.PI / 2]
    }),
    torus: (file) => ({
        patch: RevolvedPatch.circular(file, 5, 1.2),
        surface: file.add(`TOROIDAL_SURFACE('',${file.placement()},5.,1.2)`),
        range: [-0.7, 1.4],
        isAngular: true,
        whole: [0, TAU]
    }),
    'revolved circle': (file) => {
        const patch = RevolvedPatch.circular(file, 5, 1.2, 0.3)
        return { patch, surface: patch.revolution(), range: [0.5, 2.6], isAngular: true, whole: [0, TAU] }
    },
    'revolved spline': (file) => {
        const poles = [
            [3, 0],
            [4.2, 0.4],
            [4.4, 1.9],
            [3.1, 2.6]
        ]
        const patch = RevolvedPatch.cubic(file, poles)
        return { patch, surface: patch.revolution(), range: [0.1, 0.9], whole: [0, 1] }
    },
    'line outwards and up': sweepLine([2, 0], [3.1, 2.2]),
    'line inwards and down': sweepLine([4, 3], [2.9, 0.8]),
    'line parallel to the axis': sweepLine([2, 0], [2, 1]),
    'line against the axis': sweepLine([2, 4], [2, 3]),
    'line away from the axis': sweepLine([1, 1], [4, 1]),
    'line towards the axis': sweepLine([4, 1], [1, 1])
}

/**
 * Converts angles.
 * @param {number[]} angles Angles in radians.
 * @returns {number[]} The same angles in degrees.
 */
function toDegrees(angles) {
    return angles.map((angle) => (angle * 180) / Math.PI)
}

/**
 * Imports a file and compares its only face with the measures of the surface.
 * @param {Uint8Array} bytes STEP file.
 * @param {{area: number, vector: number[]}} expected Area and integral of the surface normal.
 * @param {1|-1} direction Direction of the face against the surface.
 * @param {string} name Name of the case.
 * @returns {Promise<void>} Resolves after the comparison with the default and with fine settings.
 */
async function assertFace(bytes, { area, vector }, direction, name) {
    for (const parameters of [null, fine]) {
        const mesh = MeshMeasures.ofResult(await ReadStepFile(bytes, parameters))
        const message = `${name}: ${JSON.stringify({ parameters, area, vector, direction, mesh })}`
        assert.ok(Math.abs(mesh.area - area) < 0.02 * area, message)
        assert.ok(mesh.folded < 0.005 * area, message)
        for (const [axis, value] of vector.entries()) {
            assert.ok(Math.abs(mesh.vector[axis] - direction * value) < 0.02 * area, message)
        }
    }
}

test('a trimmed surface without edges shows the part that its limits leave', async () => {
    for (const [name, write] of Object.entries(bases)) {
        for (const us of [
            [0.4, 1.9],
            [0, TAU]
        ]) {
            for (const isInSet of [true, false]) {
                const file = new GeneratedStepFaces()
                const { patch, surface, range, limits = range } = write(file)
                const trimmed = file.trim(surface, us, limits)
                if (!isInSet) {
                    file.pointFace(trimmed, patch.point(us[0], range[0]))
                }
                const bytes = file.bytes({ surfaces: isInSet ? [trimmed] : null })
                await assertFace(bytes, patch.measure(us, range), 1, `${name}, ${us}, ${isInSet ? 'set' : 'shell'}`)
            }
        }
    }
})

test('a reversed parameter turns a trimmed surface around', async () => {
    const us = [0.4, 1.9]
    for (const [name, write] of Object.entries(bases)) {
        for (const [senses, direction] of [
            [[false, true], -1],
            [[true, false], -1],
            [[false, false], 1]
        ]) {
            for (const sameSense of [true, false]) {
                const file = new GeneratedStepFaces()
                const { patch, surface, range, limits = range } = write(file)
                file.pointFace(file.trim(surface, us, limits, senses), patch.point(us[0], range[0]), { sameSense })
                const expected = patch.measure(us, range)
                await assertFace(file.bytes(), expected, sameSense ? direction : -direction, `${name}, ${senses}, ${sameSense}`)
            }
        }
    }
})

test('limits in descending order reverse an open profile and pass the start of a closed one', async () => {
    for (const [name, isClosed] of [
        ['cylinder', false],
        ['line outwards and up', false],
        ['line towards the axis', false],
        ['revolved spline', false],
        ['revolved circle', true]
    ]) {
        const file = new GeneratedStepFaces()
        const { patch, surface, range } = bases[name](file)
        const trimmed = file.trim(surface, [0.4, 1.9], range.toReversed())
        const part = isClosed ? [range[1], range[0] + TAU] : range
        await assertFace(file.bytes({ surfaces: [trimmed] }), patch.measure([0.4, 1.9], part), isClosed ? 1 : -1, name)
    }
})

test('the limits of a trimmed surface have the angular unit of the file', async () => {
    for (const name of [
        'cylinder',
        'sphere',
        'torus',
        'revolved circle',
        'revolved spline',
        'line outwards and up',
        'line towards the axis'
    ]) {
        for (const isInSet of [true, false]) {
            const file = new GeneratedStepFaces()
            const { patch, surface, range, isAngular } = bases[name](file)
            const us = [0.4, 1.9]
            const trimmed = file.trim(surface, toDegrees(us), isAngular ? toDegrees(range) : range)
            if (!isInSet) {
                file.pointFace(trimmed, patch.point(us[0], range[0]))
            }
            const bytes = file.bytes({ surfaces: isInSet ? [trimmed] : null, usesDegrees: true })
            await assertFace(bytes, patch.measure(us, range), 1, `${name}, ${isInSet ? 'set' : 'shell'}`)
        }
    }
})

test('a surface with natural limits needs neither a trim nor edges', async () => {
    for (const [name, write] of Object.entries(bases)) {
        for (const isInSet of [true, false]) {
            const file = new GeneratedStepFaces()
            const { patch, surface, whole } = write(file)
            if (whole) {
                if (!isInSet) {
                    file.pointFace(surface, patch.point(0, whole[0]))
                }
                const bytes = file.bytes({ surfaces: isInSet ? [surface] : null })
                await assertFace(bytes, patch.measure([0, TAU], whole), 1, `${name}, ${isInSet ? 'set' : 'shell'}`)
            }
        }
    }
})

test('the profile of a revolved line can carry the limits', async () => {
    const [first, last] = [1, 3]
    for (const [start, direction] of [
        [
            [2, 0],
            [0.6, 0.8]
        ],
        [
            [5, 4],
            [-0.6, -0.8]
        ],
        [
            [2, 0],
            [0, 1]
        ],
        [
            [5, 1],
            [-1, 0]
        ]
    ]) {
        const file = new GeneratedStepFaces()
        const patch = RevolvedPatch.straight(file, start, [start[0] + direction[0], start[1] + direction[1]])
        const vector = file.add(`VECTOR('',${file.direction([direction[0], 0, direction[1]])},1.)`)
        const line = file.add(`LINE('',${file.point([start[0], 0, start[1]])},${vector})`)
        const profile = file.add(`TRIMMED_CURVE('',${line},(PARAMETER_VALUE(${first}.)),(PARAMETER_VALUE(${last}.)),.T.,.PARAMETER.)`)
        const axis = file.add(`AXIS1_PLACEMENT('',${file.point([0, 0, 0])},${file.direction([0, 0, 1])})`)
        const surface = file.add(`SURFACE_OF_REVOLUTION('',${profile},${axis})`)
        file.pointFace(surface, patch.point(0, first))
        await assertFace(file.bytes(), patch.measure([0, TAU], [first, last]), 1, `${start}, ${direction}`)
    }
})

test('edges on a trimmed surface follow its reversed direction', async () => {
    for (const [name, write] of Object.entries(bases)) {
        for (const senses of [
            [true, true],
            [false, true],
            [true, false]
        ]) {
            for (const isRing of [true, false]) {
                const file = new GeneratedStepFaces()
                const { patch, surface, range, limits = range } = write(file)
                const [low, high] = range.map((value) => value + 0.1 * (0.5 * (range[0] + range[1]) - value))
                const us = isRing ? [0, TAU] : [0.4, 1.9]
                const wires = isRing ? [[patch.parallel(low, 0, TAU)], [patch.parallel(high, TAU, 0)]] : [patch.rectangle(us, [low, high])]
                // The material lies on the left of a wire when seen against the normal, which a reversed parameter turns around.
                const isTurned = senses[0] !== senses[1]
                file.face(file.trim(surface, [0, TAU], limits, senses), isTurned ? wires.map(GeneratedStepFaces.reverse) : wires)
                const direction = isTurned ? -1 : 1
                await assertFace(file.bytes(), patch.measure(us, [low, high]), direction, `${name}, ${senses}, ${isRing}`)
            }
        }
    }
})

test('a trimmed plane turns around with each reversed direction', async () => {
    for (const senses of [
        [true, true],
        [false, true],
        [true, false],
        [false, false]
    ]) {
        for (const isDescending of [false, true]) {
            for (const kind of ['set', 'point', 'edges', 'hole']) {
                const file = new GeneratedStepFaces()
                const surface = file.trim(file.plane(), isDescending ? [4, 1] : [1, 4], [0, 2], senses)
                const isTurned = (senses[0] === isDescending) === senses[1]
                const wires = [
                    [
                        file.line([1, 0, 0], [4, 0, 0]),
                        file.line([4, 0, 0], [4, 2, 0]),
                        file.line([4, 2, 0], [1, 2, 0]),
                        file.line([1, 2, 0], [1, 0, 0])
                    ]
                ]
                if (kind === 'hole') {
                    wires.push([file.arc([2.5, 1, 0], 0.5, [3, 1, 0], [3, 1, 0], { axis: [0, 0, -1] })])
                }
                if (kind === 'point') {
                    file.pointFace(surface, [1, 0, 0])
                } else if (kind !== 'set') {
                    file.face(surface, isTurned ? wires.map(GeneratedStepFaces.reverse) : wires)
                }
                const area = 6 - (kind === 'hole' ? 0.25 * Math.PI : 0)
                const bytes = file.bytes({ surfaces: kind === 'set' ? [surface] : null })
                await assertFace(bytes, { area, vector: [0, 0, area] }, isTurned ? -1 : 1, `${kind}, ${senses}, ${isDescending}`)
            }
        }
    }
})
