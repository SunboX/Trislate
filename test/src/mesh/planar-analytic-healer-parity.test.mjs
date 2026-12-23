import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = await createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Extrudes a circular segment. The curved wall has one wire, with each arc shared by a
 * planar cap and each axial line shared by the plane through the chord.
 *
 * @param {number} sweep Positive angle of the circular arcs in radians.
 * @returns {Uint8Array} STEP shell with two caps and two side faces.
 */
function buildCircularSegment(sweep) {
    const step = new GeneratedStepFaces()
    const radius = 3.75
    const height = 5.25
    const a = [radius, 0, 0]
    const b = [radius * Math.cos(sweep), radius * Math.sin(sweep), 0]
    const c = [b[0], b[1], height]
    const d = [a[0], a[1], height]
    const bottom = step.arc([0, 0, 0], radius, a, b)
    const top = step.arc([0, 0, height], radius, d, c)
    const rising = step.line(b, c)
    const falling = step.line(d, a)
    const lowerChord = step.line(a, b)
    const upperChord = step.line(c, d)
    const cylinder = step.add(`CYLINDRICAL_SURFACE('',${step.placement()},${radius})`)
    const reverse = GeneratedStepFaces.reverse
    step.face(cylinder, [[bottom, rising, ...reverse([top]), falling]])
    step.face(step.plane(step.placement([0, 0, 0], [0, 0, -1])), [[lowerChord, ...reverse([bottom])]])
    step.face(step.plane(step.placement([0, 0, height])), [[top, upperChord]])

    const outward = [a[1] - b[1], b[0] - a[0], 0]
    const chordPlane = step.plane(step.placement(a, outward, [0, 0, 1]))
    step.face(chordPlane, [reverse([rising, upperChord, falling, lowerChord])])
    return step.bytes()
}

test('planar circle amplification retains reference mesh arrays for private and observed model checks', async (t) => {
    const bytes = buildNarrowPlanarAnnulusFixture({ radius: 5.7, gap: 0.011, phase: 0.41, rotated: true, fillHole: true })
    const settings = { linearDeflectionType: 'absolute_value', linearDeflection: 0.114, angularDeflection: 1 }
    const expected = reference.ReadStepFile(bytes, settings)
    assert.equal(expected.success, true)
    assert.deepStrictEqual(await ReadStepFile(bytes, settings), expected)

    const previous = process.env.TRACE_CAD_MESH_REPAIR_COMPONENT
    const trace = t.mock.method(console, 'error', () => {})
    try {
        process.env.TRACE_CAD_MESH_REPAIR_COMPONENT = '1'
        assert.deepStrictEqual(await ReadStepFile(bytes, settings), expected)
        assert.ok(trace.mock.calls.some(({ arguments: args }) => args[0] === 'CHECKER_COMPONENT'))
    } finally {
        if (previous === undefined) {
            delete process.env.TRACE_CAD_MESH_REPAIR_COMPONENT
        } else {
            process.env.TRACE_CAD_MESH_REPAIR_COMPONENT = previous
        }
    }
})

test('line and circle polygons shared by a single-wire cylinder and its planar neighbors retain the complete mesh', async () => {
    for (const sweep of [Math.PI / 2, 4.2]) {
        const bytes = buildCircularSegment(sweep)
        for (const settings of [null, { linearUnit: 'inch', angularDeflection: 0.37 }]) {
            const expected = reference.ReadStepFile(bytes, settings)
            assert.equal(expected.success, true)
            assert.equal(expected.meshes[0].brep_faces.length, 4)
            assert.ok(expected.meshes[0].brep_faces.every((face) => face.last >= face.first))
            assert.deepStrictEqual(await ReadStepFile(bytes, settings), expected)
        }
    }
})
