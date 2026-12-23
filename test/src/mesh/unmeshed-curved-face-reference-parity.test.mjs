import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const load = createRequire(import.meta.url)

/**
 * Compares a result without triangles with the shipped reference build.
 * @param {GeneratedStepFaces} step Finished faces.
 * @param {string} label Failure label.
 * @returns {Promise<void>} Completion after all comparisons.
 */
async function assertUnmeshed(step, label) {
    const reference = await load(path.resolve(REFERENCE_MODULE))({ print() {}, printErr() {} })
    const bytes = step.bytes()
    for (const parameters of [null, { linearUnit: 'inch', linearDeflection: 0.002, angularDeflection: 0.3 }]) {
        const expected = reference.ReadStepFile(bytes, parameters)
        assert.deepEqual(
            expected.meshes.map((mesh) => mesh.index.array.length),
            [0],
            `reference ${label}`
        )
        assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected, label)
    }
}

/**
 * Evaluates a torus about the Z axis.
 * @param {number} major Major radius.
 * @param {number} minor Minor radius.
 * @param {number} u Angle about the axis.
 * @param {number} v Angle about the tube.
 * @returns {number[]} Point on the torus.
 */
function torusPoint(major, minor, u, v) {
    return [(major + minor * Math.cos(v)) * Math.cos(u), (major + minor * Math.cos(v)) * Math.sin(u), minor * Math.sin(v)]
}

// Face meshing stores no triangulation for a face without a usable wire. Closing the boundary
// polygon with a flat plate would show geometry the file does not contain.
test('a curved face whose wire bounds no area stays without triangles', async () => {
    for (const [major, minor, corners] of [
        [5, 1, [0.2, 1.4, 2.9]],
        [2, 0.5, [0, 1.6, 3.1, 4.7]],
        [8, 2.5, [0.4, 1.1, 2, 3.5, 5]]
    ]) {
        const step = new GeneratedStepFaces()
        // All corners have U=0 exactly, so the wire runs back and forth on one parameter line.
        const points = corners.map((v) => torusPoint(major, minor, 0, v))
        const wire = points.map((point, index) => step.line(point, points[(index + 1) % points.length]))
        step.face(step.add(`TOROIDAL_SURFACE('',${step.placement()},${major.toFixed(3)},${minor.toFixed(3)})`), [wire])
        await assertUnmeshed(step, `meridian polygon ${major}/${minor}, ${corners.length} corners`)
    }
})

test('one latitude around a torus does not become a flat disc', async () => {
    for (const [major, minor, v, count] of [
        [2, 0.5, 0, 4],
        [5, 1, 0.7, 1],
        [9, 3, 2.5, 3]
    ]) {
        const step = new GeneratedStepFaces()
        const points = Array.from({ length: count }, (_, index) => torusPoint(major, minor, (index * 2 * Math.PI) / count, v))
        const wire = points.map((point, index) =>
            step.arc([0, 0, minor * Math.sin(v)], major + minor * Math.cos(v), point, points[(index + 1) % count])
        )
        step.face(step.add(`TOROIDAL_SURFACE('',${step.placement()},${major.toFixed(3)},${minor.toFixed(3)})`), [wire])
        await assertUnmeshed(step, `latitude ${major}/${minor}, ${count} arcs`)
    }
})
